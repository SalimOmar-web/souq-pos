// Scan feedback for a busy counter: a short high beep when a code is recognised, a low double tone when not.
let ctx: AudioContext | null = null;
const KEY = 'souqpos.sound';

export const soundOn = () => { try { return localStorage.getItem(KEY) !== '0'; } catch { return true; } };
export const setSoundOn = (v: boolean) => { try { localStorage.setItem(KEY, v ? '1' : '0'); } catch { /* ignore */ } };

function tone(freq: number, start: number, dur: number) {
  const o = ctx!.createOscillator(); const g = ctx!.createGain();
  o.type = 'sine'; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, start);
  g.gain.exponentialRampToValueAtTime(0.18, start + 0.01);
  g.gain.exponentialRampToValueAtTime(0.0001, start + dur);
  o.connect(g).connect(ctx!.destination);
  o.start(start); o.stop(start + dur + 0.02);
}

export function scanFeedback(ok: boolean) {
  navigator.vibrate?.(ok ? 25 : [60, 60, 60]);
  if (!soundOn()) return;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    const t = ctx.currentTime;
    if (ok) tone(1760, t, 0.08);
    else { tone(330, t, 0.14); tone(262, t + 0.18, 0.18); }
  } catch { /* audio unavailable */ }
}
