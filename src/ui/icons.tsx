export type IconName =
  | 'cursor' | 'marquee' | 'bucket' | 'hand' | 'brush' | 'eraser' | 'picker' | 'transform'
  | 'eye' | 'eyeOff' | 'plus' | 'trash' | 'up' | 'down' | 'swap' | 'chevron';

const PATHS: Record<IconName, string> = {
  cursor: 'M3 2l10 7-4.5 1L7 14 3 2Z',
  marquee: 'M2.5 2.5h3M7.5 2.5h3M12.5 5v3M12.5 10v1.5M10.5 13.5h-3M5.5 13.5h-3M2.5 10V7M2.5 5V2.5',
  bucket: 'M7 2.5 13 8.5 8.5 13 2.5 7 7 2.5ZM2.5 7 8.5 13M12.5 10.5c0 1.2 1 2.2 2.3 2.2s2.2-1 2.2-2.2c0-1.1-1.1-1.8-2.2-2.5-.6.8-2.3 1.4-2.3 2.5Z',
  hand: 'M6 13V6.5a1.5 1.5 0 0 1 3 0V11m0-5V4.5a1.5 1.5 0 0 1 3 0V11m0-4.5a1.5 1.5 0 0 1 3 0V11m0-2.5a1.5 1.5 0 0 1 3 0v3.2c0 2.3-1.7 4.3-4 4.3H8.6c-1.4 0-2.6-.7-3.3-1.8L3.4 13a1.4 1.4 0 0 1 2.3-1.6L6 13Z',
  brush: 'M11.5 3.5 12.5 4.5 6.5 10.5 5.5 9.5 11.5 3.5ZM5.5 9.5 4 11l1 1-1 2.5 2.5-1 1 1 1.5-1.5L5.5 9.5Z',
  eraser: 'M8.5 4.5 13.5 9.5 9 14H6l-2.5-2.5 5-7ZM9 14h5',
  picker: 'M10.5 3.5 12.5 5.5 5.5 12.5 3 13l.5-2.5 7-7ZM11 3l2 2',
  transform: 'M2.5 5V2.5H5M11 2.5h2.5V5M13.5 11v2.5H11M5 13.5H2.5V11M4.5 4.5h7v7h-7Z',
  eye: 'M1.5 8s2.5-4 6.5-4 6.5 4 6.5 4-2.5 4-6.5 4-6.5-4-6.5-4Z M8 9.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z',
  eyeOff: 'M2 2l12 12M4.2 5.6C2.6 6.8 1.5 8 1.5 8s2.5 4 6.5 4c.9 0 1.7-.2 2.4-.5M7 4.1c.3 0 .7-.1 1-.1 4 0 6.5 4 6.5 4s-.7 1.1-1.8 2.1',
  plus: 'M8 3v10M3 8h10',
  trash: 'M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.7 9h5.6l.7-9M6.5 7v4M9.5 7v4',
  up: 'M8 12V4M4.5 7.5 8 4l3.5 3.5',
  down: 'M8 4v8M4.5 8.5 8 12l3.5-3.5',
  swap: 'M4 5h8M9 2.5 11.5 5 9 7.5M12 11H4M7 8.5 4.5 11 7 13.5',
  chevron: 'M4 6l4 4 4-4',
};

export function Icon({ name, size = 16 }: { name: IconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
