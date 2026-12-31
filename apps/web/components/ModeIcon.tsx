import type { Mode } from '@tycoon/protocol';

/** Animated line drawings for the three modes. Pure SVG and CSS, no image requests. */
export function ModeIcon({ mode }: { mode: Mode }) {
  return (
    <svg className={`mi mi-${mode}`} viewBox="0 0 96 96" aria-hidden>
      <circle className="mi-disc" cx="48" cy="48" r="34" />
      {mode === 'ranked' && (
        <>
          <path className="mi-line mi-draw" pathLength={1} d="M22 64 L18 34 L34 46 L48 24 L62 46 L78 34 L74 64 Z" />
          <path className="mi-line mi-draw" pathLength={1} d="M24 73 H72" />
          <circle className="mi-dot mi-d1" cx="18" cy="31" r="4" />
          <circle className="mi-dot mi-d2" cx="48" cy="21" r="4.5" />
          <circle className="mi-dot mi-d3" cx="78" cy="31" r="4" />
          <path className="mi-spark" d="M48 40 L51 48 L59 51 L51 54 L48 62 L45 54 L37 51 L45 48 Z" />
        </>
      )}
      {mode === 'solo' && (
        <>
          <g className="mi-card mi-c1">
            <rect className="mi-line mi-fill" x="33" y="22" width="30" height="44" rx="4" />
          </g>
          <g className="mi-card mi-c3">
            <rect className="mi-line mi-fill" x="33" y="22" width="30" height="44" rx="4" />
          </g>
          <g className="mi-card mi-c2">
            <rect className="mi-line mi-fill" x="33" y="22" width="30" height="44" rx="4" />
            <path className="mi-pip" d="M48 34 L56 44 L48 54 L40 44 Z" />
          </g>
        </>
      )}
      {mode === 'friends' && (
        <>
          <g className="mi-ring mi-r1">
            <circle className="mi-line" cx="37" cy="48" r="15" />
          </g>
          <g className="mi-ring mi-r2">
            <circle className="mi-line mi-hot" cx="59" cy="48" r="15" />
          </g>
          <circle className="mi-dot mi-d2" cx="48" cy="48" r="3.5" />
        </>
      )}
    </svg>
  );
}
