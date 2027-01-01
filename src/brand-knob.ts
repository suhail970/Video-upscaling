const KNOB_SVG = `
<svg width="38" height="38" viewBox="0 0 100 100" aria-hidden="true">
  <path d="M50 0 C10 0 0 10 0 50 C0 90 10 100 50 100 C90 100 100 90 100 50 C100 10 90 0 50 0 Z" fill="#5145cd"/>
  <g fill="#fff">
    <rect class="brand-knob-blk" x="26" y="26" width="48" height="48" rx="9" opacity="0.28"/>
    <rect class="brand-knob-blk" style="animation-delay:.18s" x="26" y="42" width="32" height="32" rx="7" opacity="0.56"/>
    <rect class="brand-knob-blk" style="animation-delay:.36s" x="26" y="57" width="17" height="17" rx="4.5"/>
  </g>
</svg>`;

/**
 * Replaces ImageCompare viewer's default circle arrows with the animated
 * upscaler.video squircle brand knob.
 */
export function attachBrandKnob(container: HTMLElement | null): void {
  if (!container) return;
  const control = container.querySelector('.icv__control');
  if (!control) return;
  if (control.querySelector('.brand-knob')) return;

  const knob = document.createElement('div');
  knob.className = 'brand-knob';
  knob.innerHTML = KNOB_SVG;
  control.appendChild(knob);
}

