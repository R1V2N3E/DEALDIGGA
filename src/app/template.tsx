/**
 * Route template (R-10 motion system): remounts on every navigation, giving
 * each page a soft enter transition. Opacity only — no transform, so
 * position:fixed descendants (dialogs, panels, bulk bars) are never
 * re-anchored. Collapses under prefers-reduced-motion with the rest of the
 * motion system (globals.css).
 */
export default function Template({ children }: { children: React.ReactNode }) {
  return <div className="anim-fade-in">{children}</div>;
}
