// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { lineDiff, patchLines } from './chatDiff';
import { colourDiff } from './diffColours';
import { findRanges } from './useChatFind';

describe('diff line numbers', () => {
  it('counts each side from its start, and gives none when the start is unknown', () => {
    expect(lineDiff('a\nb', 'a\nB', 40, 40).map((line) => line.no)).toEqual([40, 41, 41]);
    expect(lineDiff('b', 'B', 40).map((line) => line.no)).toEqual([undefined, 40]);
    expect(lineDiff('a', 'b').map((line) => line.no)).toEqual([undefined, undefined]);
    expect(lineDiff('', 'x\ny\n', 1, 1).map((line) => line.no)).toEqual([1, 2, undefined]);
  });

  it('reads a patch hunk header, and only as far as the hunk goes', () => {
    const lines = patchLines('@@ -7,2 +9,2 @@ fn a()\n x\n-y\n+z\n--- a/next\n@@\n+w');
    expect(lines.map((line) => line.no)).toEqual([undefined, 9, 8, 10, undefined, undefined, undefined]);
    expect(patchLines('*** Add File: a.ts\n+one\n+two\n*** End Patch').map((line) => line.no)).toEqual([undefined, 1, 2, undefined]);
  });
});

describe('diff colours', () => {
  it('keeps every line text, colours a comment across lines, and leaves an unknown kind plain', async () => {
    const lines = lineDiff('', 'const a = "<b>";\n/* one\ntwo */', 1);
    const colours = (await colourDiff(lines, 'src\\a.ts'))!;
    expect(lines.map((line) => colours.get(line)!.map((piece) => piece.text).join(''))).toEqual(lines.map((line) => line.text));
    expect(colours.get(lines[2]!)![0]!.className).toBe('tok-comment');
    expect(await colourDiff(lines, 'a.unknown')).toBeNull();
  });

  it('still finds words that colouring split apart', () => {
    const root = document.createElement('div');
    root.innerHTML = '<span class="ck-agc-line-text"><span>const</span> a</span><span class="ck-agc-line-text">b</span>';
    expect(findRanges(root, 'st a').map(String)).toEqual(['st a']);
    expect(findRanges(root, 'ab')).toEqual([]);
  });
});
