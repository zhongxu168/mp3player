// Audio analysis Web Worker — offloads waveform, BPM, and energy curve computation
'use strict';

function computeWaveform(channel, numSamples) {
  const samples = Math.min(numSamples, Math.floor(channel.length / 80));
  const blockSize = Math.floor(channel.length / samples);
  const peaks = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    let max = 0;
    const start = i * blockSize;
    const end = Math.min(start + blockSize, channel.length);
    for (let j = start; j < end; j++) {
      const abs = channel[j] < 0 ? -channel[j] : channel[j];
      if (abs > max) max = abs;
    }
    peaks[i] = max;
  }
  const maxPeak = peaks.reduce((a, b) => a > b ? a : b, 1);
  for (let i = 0; i < peaks.length; i++) peaks[i] /= maxPeak;
  return peaks;
}

function detectBPM(channel, sampleRate) {
  const hopSize = 512;
  const totalHops = Math.floor(channel.length / hopSize);
  const energies = new Float32Array(totalHops);
  for (let i = 0; i < totalHops; i++) {
    let sum = 0;
    const start = i * hopSize;
    const end = Math.min(start + hopSize, channel.length);
    for (let j = start; j < end; j++) sum += channel[j] * channel[j];
    energies[i] = sum / (end - start);
  }
  const flux = new Float32Array(totalHops);
  for (let i = 1; i < totalHops; i++) flux[i] = Math.max(0, energies[i] - energies[i - 1]);
  const sortedFlux = Array.from(flux).sort((a, b) => a - b);
  const median = sortedFlux[Math.floor(sortedFlux.length / 2)];
  const deviations = sortedFlux.map(v => Math.abs(v - median));
  deviations.sort((a, b) => a - b);
  const mad = deviations[Math.floor(deviations.length / 2)];
  const threshold = median + 2.5 * mad;
  const onsetTimes = [];
  for (let i = 1; i < flux.length - 1; i++) {
    if (flux[i] > threshold && flux[i] > flux[i - 1] && flux[i] > flux[i + 1]) {
      onsetTimes.push(i * hopSize / sampleRate);
    }
  }
  if (onsetTimes.length < 4) {
    const avgEnergies = Array.from(energies);
    const eMedian = avgEnergies.sort((a, b) => a - b)[Math.floor(avgEnergies.length / 2)];
    const eThreshold = eMedian * 2.5;
    onsetTimes.length = 0;
    for (let i = 8; i < energies.length - 1; i++) {
      const localMean = (energies[i - 4] + energies[i - 3] + energies[i - 2] + energies[i - 1]) / 4;
      if (energies[i] > localMean * 1.6 && energies[i] > eThreshold && energies[i] > energies[i - 1]) {
        onsetTimes.push(i * hopSize / sampleRate);
      }
    }
  }
  let bpm = 0, beatInterval = 0;
  if (onsetTimes.length > 5) {
    const intervals = [];
    for (let i = 1; i < onsetTimes.length; i++) intervals.push(onsetTimes[i] - onsetTimes[i - 1]);
    const validIntervals = intervals.filter(i => i >= 0.25 && i <= 1.2);
    if (validIntervals.length > 3) {
      const maxLag = Math.min(50, validIntervals.length - 1);
      const autocorr = new Float32Array(maxLag);
      for (let lag = 1; lag < maxLag; lag++) {
        let sum = 0;
        for (let i = 0; i < validIntervals.length - lag; i++) sum += validIntervals[i] * validIntervals[i + lag];
        autocorr[lag] = sum;
      }
      let bestLag = 1;
      for (let lag = 2; lag < maxLag; lag++) { if (autocorr[lag] > autocorr[bestLag]) bestLag = lag; }
      let sumInterval = 0, count = 0;
      for (let i = 0; i + bestLag < validIntervals.length; i++) {
        let seg = 0;
        for (let j = i; j < i + bestLag && j < validIntervals.length; j++) seg += validIntervals[j];
        sumInterval += seg / bestLag; count++;
      }
      bpm = Math.round(60 / (sumInterval / count));
      if (bpm < 50 || bpm > 220) {
        const sorted = [...validIntervals].sort((a, b) => a - b);
        bpm = Math.round(60 / sorted[Math.floor(sorted.length / 2)]);
      }
      if (bpm >= 50 && bpm <= 220) beatInterval = 60 / bpm;
    }
  }
  return { bpm, beatInterval, detectionData: onsetTimes };
}

function computeEnergyCurve(channel, sampleRate) {
  const ws = Math.floor(sampleRate * 0.25);
  const curve = [];
  for (let i = 0; i < channel.length; i += ws) {
    let sum = 0;
    const end = Math.min(i + ws, channel.length);
    for (let j = i; j < end; j++) sum += channel[j] * channel[j];
    curve.push({ time: i / sampleRate, energy: Math.sqrt(sum / (end - i)) });
  }
  const maxEnergy = curve.reduce((max, c) => c.energy > max ? c.energy : max, 0.001);
  for (const c of curve) c.energy /= maxEnergy;
  return curve;
}

self.onmessage = function(e) {
  const { id, channel, sampleRate } = e.data;
  try {
    const waveform = computeWaveform(channel, 200);
    const bpmResult = detectBPM(channel, sampleRate);
    const energyCurve = computeEnergyCurve(channel, sampleRate);
    self.postMessage({ id, waveform: waveform.buffer, ...bpmResult, energyCurve }, [waveform.buffer]);
  } catch (err) {
    self.postMessage({ id, error: err.message });
  }
};
