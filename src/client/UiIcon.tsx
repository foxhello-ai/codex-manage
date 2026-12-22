import type { ReactNode } from "react";

const paths = {
  chat: <path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 3V6a2 2 0 0 1 1-2ZM8 9h9M8 13h5" />,
  tasks: <path d="M3 6l2 2 4-4m3 2h9M3 13l2 2 4-4m3 2h9M3 20h18" />,
  person: <><circle cx="12" cy="8" r="4"/><path d="M4 21a8 7 0 0 1 16 0"/></>,
  bell: <path d="M6 9a6 6 0 0 1 12 0c0 5 2 6 2 8H4c0-2 2-3 2-8M10 20q2 2 4 0" />,
  arrowUp: <path d="M12 20V4m-7 7 7-7 7 7" />,
  bolt: <path d="M14 2 4 14h7l-1 8L20 10h-7Z" />,
  local: <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M12 17v3M8 20h8" /></>,
  ssh: <><rect x="3" y="3" width="18" height="7" rx="2" /><rect x="3" y="14" width="18" height="7" rx="2" /><path d="M7 6.5h1M7 17.5h1" /></>,
  chevronDown: <path d="m6 9 6 6 6-6" />,
  refresh: <path d="M20 10a8 8 0 1 0-.8 6M20 4v6h-6" />,
  enter: <path d="M20 5v9H4m5-5-5 5 5 5" />,
  terminal: <><path d="m5 6 6 6-6 6M13 18h6" /></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  settings: <><path d="m9 3-.6 2.2-2 .9-2-.6-2 3.4 1.5 1.6v2.4l-1.5 1.6 2 3.4 2-.6 2 .9L9 21h4l.6-2.2 2-.9 2 .6 2-3.4-1.5-1.6v-2.4l1.5-1.6-2-3.4-2 .6-2-.9L13 3Z" /><circle cx="11" cy="12" r="3" /></>,
  logout: <><path d="M10 4H5v16h5M14 8l4 4-4 4M9 12h10" /></>,
  panel: <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16M5.5 8h1M5.5 12h1" /></>,
  pencil: <><path d="m15 4 5 5M4 20l5-1L20 8a2.1 2.1 0 0 0-5-5L4 14Z" /></>,
  folder: <path d="M3 7V5a2 2 0 0 1 2-2h4l3 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Zm0 0h18" />,
  back: <path d="m14 5-7 7 7 7" />,
  close: <path d="m6 6 12 12M6 18 18 6" />,
} satisfies Record<string, ReactNode>;

export function UiIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="uiIcon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]}</svg>;
}
