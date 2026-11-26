import type { ReactElement } from 'react';

const P: Record<string, ReactElement> = {
  select: <path d="M5 3.5l10.5 6.2-4.6 1.2 2.7 4.9-1.9 1-2.7-4.9-3.3 3.3z" />,
  hand: <path d="M7 10V5.2a1.2 1.2 0 012.4 0V9m0-.5V3.9a1.2 1.2 0 012.4 0V9m0-3.6a1.2 1.2 0 012.4 0V10m0-2.2a1.2 1.2 0 012.4 0v4.7c0 3-2 5-5 5h-.8c-1.7 0-2.8-.7-3.8-2.100L3.8 11.300a1.25 1.25 0 012-1.500L7 11.2" />,
  pen: <><path d="M4 16l1-4L14 3l3 3-9 9-4 1z" /><path d="M12.5 4.500l3 3" /></>,
  rect: <rect x="3.5" y="5" width="13" height="10" rx="2" />,
  ellipse: <ellipse cx="10" cy="10" rx="6.8" ry="5.5" />,
  diamond: <path d="M10 3.200L17 10l-7 6.800L3 10z" />,
  arrow: <><path d="M4 16L15.5 4.5" /><path d="M9 4.200h6.800V11" /></>,
  line: <path d="M4 16L16 4" />,
  text: <><path d="M4.5 6V4.500h11V6" /><path d="M10 4.500v11.500M7.8 16h4.4" /></>,
  note: <><path d="M4 4h12v8l-4 4H4z" /><path d="M16 12h-4v4" /></>,
  image: <><rect x="3.5" y="4.5" width="13" height="11" rx="2" /><circle cx="7.5" cy="8.3" r="1.2" /><path d="M4 14l3.8-3.5 2.7 2.3 2.3-1.8 3.2 2.8" /></>,
  eraser: <><path d="M8.5 16L3.8 11.300a1.2 1.2 0 010-1.700L10 3.400a1.2 1.2 0 011.7 0l4.5 4.500a1.2 1.2 0 010 1.700L9.8 16z" /><path d="M6.8 6.700l6.2 6.200M8 16h8.5" /></>,
  undo: <><path d="M7 4L3.5 7.5 7 11" /><path d="M3.8 7.500H12a4.5 4.5 0 010 9H8" /></>,
  redo: <><path d="M13 4l3.5 3.500L13 11" /><path d="M16.2 7.500H8a4.5 4.5 0 000 9h4" /></>,
  history: <><path d="M3.5 10a6.5 6.5 0 101.9-4.600L3.5 7.3" /><path d="M3.5 3.800v3.500H7M10 6.500V10l2.5 1.5" /></>,
  download: <><path d="M10 3.500v9M6.5 9.500L10 13l3.5-3.5" /><path d="M4 16.500h12" /></>,
  minus: <path d="M5 10h10" />,
  plus: <path d="M5 10h10M10 5v10" />,
  fit: <path d="M3.5 7.500v-4h4M12.5 3.500h4v4M16.5 12.500v4h-4M7.5 16.500h-4v-4" />,
  close: <path d="M5 5l10 10M15 5L5 15" />,
  palette: <><circle cx="10" cy="10" r="6.5" /><circle cx="10" cy="10" r="2.3" fill="currentColor" stroke="none" /></>,
  alignLeft: <path d="M4 5.500h12M4 10h7M4 14.500h10" />,
  alignCenter: <path d="M4 5.500h12M6.5 10h7M5 14.500h10" />,
  alignRight: <path d="M4 5.500h12M9 10h7M6 14.500h10" />,
  front: <><rect x="7.5" y="3.5" width="9" height="9" rx="1.5" fill="currentColor" fillOpacity=".25" /><path d="M5 7.500H4.500a1 1 0 00-1 1v7a1 1 0 001 1h7a1 1 0 001-1V15" /></>,
  back: <><rect x="3.5" y="7.5" width="9" height="9" rx="1.5" /><path d="M7.5 5V4.500a1 1 0 011-1h7a1 1 0 011 1v7a1 1 0 01-1 1H15" strokeDasharray="2 2" /></>,
  trash: <path d="M4 6h12M8 6V4.200h4V6M5.5 6l.7 10h7.600l.7-10M8.5 8.800v4.700M11.5 8.800v4.7" />,
  copy: <><rect x="7" y="7" width="9.5" height="9.5" rx="1.8" /><path d="M13 4.500V4a.5.5 0 00-.5-.5H4a.5.5 0 00-.5.500v8.500a.5.5 0 00.5.500h.500" /></>,
};

export type IconName = keyof typeof P;

export function Icon({ name, size = 20 }: { name: string; size?: number }): ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {P[name]}
    </svg>
  );
}
