import type { WorldVfxPulse } from '../arena/types.js';

type Sound = NonNullable<WorldVfxPulse['sound']>;
// Frequency, ending frequency, decay in seconds, peak gain.
type Tone = readonly [number, number, number, number];
const voices: Record<Sound, readonly Tone[]> = {
  graze: [[1640, 940, .045, .018]],
  grip: [[1270, 920, .026, .035], [2280, 1960, .055, .014]],
  twin_cut: [[190, 62, .14, .10], [1840, 480, .10, .055]],
  flank_right: [[1270, 370, .085, .055]],
  flank_left: [[780, 260, .11, .065]],
};

export function createVectorBladeAudio() {
  let audio: AudioContext | undefined;
  const heard = new WeakSet<WorldVfxPulse>();
  function unlock() {
    if (!window.AudioContext) return;
    audio ??= new AudioContext();
    if (audio.state === 'suspended') void audio.resume().catch(() => {});
  }
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);

  return (pulses: readonly WorldVfxPulse[]) => {
    if (!audio || audio.state !== 'running') return;
    // The world emits a pulse at age zero exactly once per live simulation tick.
    const played = new Set<Sound>();
    for (const pulse of pulses) {
      const {sound, age} = pulse;
      if (!sound || age !== 0 || heard.has(pulse)) continue;
      heard.add(pulse);
      if (played.has(sound)) continue;
      played.add(sound);
      for (const [start, end, decay, volume] of voices[sound]) {
        const oscillator = audio.createOscillator(), envelope = audio.createGain();
        const now = audio.currentTime;
        oscillator.type = 'triangle';
        oscillator.frequency.setValueAtTime(start, now);
        oscillator.frequency.exponentialRampToValueAtTime(end, now + decay);
        envelope.gain.setValueAtTime(.0001, now);
        envelope.gain.exponentialRampToValueAtTime(volume, now + .003);
        envelope.gain.exponentialRampToValueAtTime(.0001, now + decay);
        oscillator.connect(envelope).connect(audio.destination);
        oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
        oscillator.start(now);
        oscillator.stop(now + decay);
      }
    }
  };
}
