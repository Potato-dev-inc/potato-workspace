// The blocked card never says "stopped" or "your files are safe" when the app's No did not get through.
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { BlockedCard } from './Cards';
import { F, T } from './copy';

const card = (stopped: boolean) => renderToStaticMarkup(<BlockedCard agent="Codex" what="delete files" stopped={stopped} onOk={() => {}} onTell={() => {}} />);

it('says it was stopped only when it was', () => {
  expect(card(true)).toContain(T.blockedSafe);
  expect(card(true)).toContain(F.blockedTell('Codex'));
  const failed = card(false);
  expect(failed).toContain(T.blockedNot);
  for (const text of [F.stoppedAgent('Codex'), T.blockedSafe, F.blockedTell('Codex')]) expect(failed).not.toContain(text);
});
