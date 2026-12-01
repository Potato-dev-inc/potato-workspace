import { describe, expect, it } from 'vitest';
import { pickedOfAnswerText, questionsOfCall } from './questionCall';

const input = { questions: [{ is_multi_select: true, options: ['A', 'B'], question: 'Which?' }] };

describe('questionsOfCall', () => {
  it('knows the tool by its name', () => {
    expect(questionsOfCall({ name: 'ask_question', input })?.[0]?.options.map((o) => o.label)).toEqual(['A', 'B']);
  });
  it('knows Antigravity\'s call: the name is only a kind, the tool is in the summary; is_multi_select means several', () => {
    const q = questionsOfCall({ name: 'other', summary: 'Run ask_question', input });
    expect(q?.[0]).toMatchObject({ question: 'Which?', multiple: true });
  });
  it('ignores another tool with questions-shaped input', () => {
    expect(questionsOfCall({ name: 'other', summary: 'Run mcp_x_run_agent', input })).toBeNull();
  });

  it('reads one or several app-sent answer lines, and nothing a person typed', () => {
    expect(pickedOfAnswerText(['My answer to "A?": x', 'My answer to "B?": y, z'].join(String.fromCharCode(10)))).toBe('x · y, z');
    expect(pickedOfAnswerText('My answer to "A?": x and then more words I typed')).toBe('x and then more words I typed');
    expect(pickedOfAnswerText('hello')).toBeNull();
    expect(pickedOfAnswerText(['My answer to "A?": x', 'and I typed this'].join(String.fromCharCode(10)))).toBeNull();
  });
});
