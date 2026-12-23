// Build-time stubs. Keys are app source paths (under packages/app/src, no extension): the stub replaces that module before
// it is read, so the real module (and everything only it imports) is not in dist/. Nothing here acts: components draw
// nothing, calls reject, listeners never fire. A value starting with "file:" is a file in ui/stubs/ (for JSX).
const nullComponents = (...names) => names.map((n) => `export const ${n} = () => null;`).join('\n');
const noop = (...names) => names.map((n) => `export const ${n} = () => {};`).join('\n');

const TAURI = `
const no = () => Promise.reject(new Error('read-only page'));
export const invoke = no, emit = no, emitTo = no, open = no, save = no, ask = no, message = no, confirm = no, openUrl = no, revealItemInDir = no, appDataDir = no, homeDir = no, join = no;
export const listen = () => Promise.resolve(() => {});
export const once = listen;
export const convertFileSrc = () => '';
export const isTauri = () => false;
export class Channel { onmessage = () => {}; }
export class Store { get() { return Promise.resolve(undefined); } set() { return no(); } save() { return no(); } }
export const load = () => Promise.resolve(new Store());
export const getCurrentWindow = () => ({}), getCurrentWebviewWindow = () => ({});
`;

// [pattern for the import text, key, source]: packages that can act on the computer
export const PACKAGE_STUBS = [[/^@tauri-apps\//, 'tauri', TAURI]];

export const STUBS = {
  'lib/tauri-core': TAURI,

  // The message box and everything that sends, stops, retries, allows, denies, undoes, keeps, branches, remembers or exports.
  'components/chat/ResponseActions': nullComponents('ResponseActions'),
  'components/chat/RememberSelection': nullComponents('RememberSelection'),
  'components/chat/TurnEndingButtons': nullComponents('TurnEndingButtons'),
  'components/chat/AttachmentChips': nullComponents('AttachmentChips'),
  'components/chat/WorkflowCard': nullComponents('WorkflowCard', 'MarkupCard'),
  'components/chat/ChatLookSwitches': nullComponents('ChatLookSwitches', 'LookSwitch'),
  'components/artifacts/ArtifactCard': nullComponents('ArtifactCard'),
  'components/files/OpenInEditor': nullComponents('EditorMenuItems'),
  'lib/artifact-side': noop('openArtifactBeside'),
  'lib/artifacts': `export const ARTIFACT_NOTICE = 'artifact';`,
  'lib/potatoCheck': `export const registerPaneTurns = () => undefined;`,
  'hooks/useMarkupSends': `export const useMarkupSends = () => [];`,
  'whatsnew/registry': noop('useRegisterAction'),
  'lib/deviceNames.desktop': `export const loadDesktopDeviceNames = () => Promise.resolve({});`,
  'lib/chatMore': `export const desktopPictureSource = () => null;`,
  'components/chat/useCopy': `export const useCopy = () => ({ state: 'idle', copy: () => Promise.resolve() });`,
  // A file named in the agent's text is plain text here (never a button that opens it); syntax colours are left out of diffs.
  'components/chat/FileRef': `import { createContext } from 'react';\nexport const InLink = createContext(false);\nexport const FileRef = ({ children }) => children;`,
  'components/chat/diffColours': `export const useDiffColours = () => null;`,
  // Pictures are not loaded (the page reads no files): only the words show. A question is read-only: no option buttons, no text box.
  'components/chat/ChatPicture': 'file:ChatPicture.tsx',
  'components/chat/QuestionCard': 'file:QuestionCard.tsx',
};

// Small in-memory edits to modules that are kept (the files under packages/app are never touched). A pattern that no longer
// matches fails the build. Two kinds: remove a Copy button; and let a running turn's tool rows open (see ActivityLine below).
export const PATCHES = {
  // The desktop folds a running turn's tool calls into a short step list and opens the rows only when the turn ends. A reader
  // who is only watching wants the input, output and diff while the helper works (and while it waits for an answer), so here
  // the rows follow the view mode (Verbose: open) and the header opens and closes them, running or not.
  'components/chat/ActivityLine': [
    [/const open = !live && \(toggled \?\? \(verbose \|\| foundHere\)\);/, 'const open = toggled ?? (verbose || foundHere);'],
    [/aria-expanded=\{live \? !stepsHidden : open\}/, 'aria-expanded={open}'],
    [/onClick=\{\(\) => \(live \? setStepsHidden\(!stepsHidden\) : setToggled\(!open\)\)\}/, 'onClick={() => setToggled(!open)}'],
    [/\{live && !stepsHidden && \(/, '{live && !open && !stepsHidden && ('],
  ],
  'components/chat/ChatMarkdown': [[/<button type="button" className="ck-chat-md-copy"[\s\S]*?<\/button>/, '']],
  'components/chat/ToolDetail': [
    [/function CopyButton\(/, 'function CopyButtonOff('],
    [/(\/\*\*\r?\n \* An edit as a file card)/, 'const CopyButton = () => null;\n$1'],
  ],
};
