import { Panel } from '../ui/kit.tsx';
import { SECTION_INFO, type Section } from './router.ts';

/** What an area shows until it's built. */
export function Soon({ section }: { section: Section }) {
  return (
    <div className="band band--fill">
      <Panel title={SECTION_INFO[section].title}>
        <p className="empty">This area is being rebuilt for the web.</p>
      </Panel>
    </div>
  );
}
