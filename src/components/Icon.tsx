import React from 'react';

const glyphs = {
  close: <path d="M5 5l14 14M19 5 5 19"/>,
  file: <><path d="M13 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10z"/><path d="M13 3v7h7M8 15h8m-8 3h5"/></>,
  shield: <><path d="m12 3 8 3v6c0 4.2-3.4 7.4-8 9-4.6-1.6-8-4.8-8-9V6z"/><path d="m9 12 2 2 4-4"/></>,
  settings: <><circle cx="12" cy="12" r="3.25"/>
    <path d="M10.5 1.5h3l.4 2.8 2.2.9 2.3-1.7 2.1 2.1-1.7 2.3.9 2.2 2.8.4v3l-2.8.4-.9 2.2 1.7 2.3-2.1 2.1-2.3-1.7-2.2.9-.4 2.8h-3l-.4-2.8-2.2-.9-2.3 1.7-2.1-2.1 1.7-2.3-.9-2.2-2.8-.4v-3l2.8-.4.9-2.2-1.7-2.3 2.1-2.1 2.3 1.7 2.2-.9z"/></>,
  down: <><path d="m6 9 6 6 6-6"/></>,
  right: <><path d="m9 6 6 6-6 6"/></>,
  left: <><path d="m15 6-6 6 6 6"/></>,
  export: <><path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/></>,
  eye: <><path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/></>,
  check: <><circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/></>,
  minus: <><path d="M6 12h12"/></>,
  plus: <><path d="M6 12h12m-6-6v12"/></>,
  fit: <><path d="M4 9V4h5m6 0h5v5m0 6v5h-5m-6 0H4v-5"/></>,
};

export function Icon({ name }: { name: keyof typeof glyphs }) {
  return <svg aria-hidden="true" className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round">{glyphs[name]}</svg>;
}
