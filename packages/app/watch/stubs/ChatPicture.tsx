// A picture the agent names in its text is not loaded on this page (it reads no files): only its words show.
import { createContext } from 'react';

export const PictureSourceContext = createContext<unknown>(null);

export function ChatPicture({ alt }: { alt: string; path: string }) {
  return <span>{alt}</span>;
}
