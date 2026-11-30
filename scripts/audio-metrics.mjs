// Full generated impact FFT, with zero padding only; no reference-video samples.
export function spectrumMetrics(samples, sampleRate) {
  let n = 1; while (n < samples.length) n *= 2;
  const real = new Float64Array(n), imag = new Float64Array(n);
  real.set(samples);
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [real[i], real[j]] = [real[j], real[i]];
  }
  for (let size = 2; size <= n; size *= 2) {
    for (let start = 0; start < n; start += size) for (let k = 0; k < size / 2; k++) {
      const angle = -2 * Math.PI * k / size, a = start + k, b = a + size / 2;
      const r = real[b] * Math.cos(angle) - imag[b] * Math.sin(angle);
      const q = real[b] * Math.sin(angle) + imag[b] * Math.cos(angle);
      real[b] = real[a] - r; imag[b] = imag[a] - q;
      real[a] += r; imag[a] += q;
    }
  }
  let energy = 0, centroid = 0, low = 0, mid = 0, high = 0, ultrasonicEdge = 0;
  for (let i = 0; i <= n / 2; i++) {
    const power = real[i] ** 2 + imag[i] ** 2, hz = i * sampleRate / n;
    energy += power; centroid += power * hz;
    if (hz < 1500) low += power;
    else if (hz < 3000) mid += power;
    else if (hz < 8000) high += power;
    if (hz >= 10000) ultrasonicEdge += power;
  }
  return { centroidHz: centroid / energy, below1500: low / energy, band1500to3000: mid / energy,
    band3000to8000: high / energy, above10000: ultrasonicEdge / energy };
}

export function envelopeMetrics(samples, sampleRate) {
  let energy = 0, peak = 0;
  for (const value of samples) { energy += value * value; peak = Math.max(peak, Math.abs(value)); }
  let cumulative = 0, energy95 = 0, lastAbove20dB = 0;
  for (let i = 0; i < samples.length; i++) {
    cumulative += samples[i] ** 2;
    if (cumulative < energy * 0.95) energy95 = (i + 1) / sampleRate;
    if (Math.abs(samples[i]) >= peak * 0.1) lastAbove20dB = i / sampleRate;
  }
  return { peak, rms: Math.sqrt(energy / samples.length), energy95, lastAbove20dB };
}

export function normalizedCorrelation(a, b, count) {
  let cross = 0, aa = 0, bb = 0;
  for (let i = 0; i < Math.min(count, a.length, b.length); i++) { cross += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
  return cross / Math.sqrt(aa * bb);
}
