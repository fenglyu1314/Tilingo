export type IconName =
  | 'cursor' | 'marquee' | 'bucket' | 'hand' | 'brush' | 'line' | 'eraser' | 'picker' | 'transform'
  | 'eye' | 'eyeOff' | 'plus' | 'trash' | 'up' | 'down' | 'swap' | 'chevron' | 'reset'
  | 'lock' | 'unlock' | 'image' | 'copy' | 'sort'
  | 'selectionNew' | 'selectionAdd' | 'selectionSubtract' | 'selectionIntersect';

/** fill = 只填充；stroke = 只描边；both = 填充并描边。未指定 mode 的路径默认只描边。 */
type IconMode = 'fill' | 'stroke' | 'both';
type IconPath = readonly [d: string, mode?: IconMode];

const circle = (x: number, y: number, r: number) =>
  `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;

const eyeOutline =
  'M2.5 7C5.1 2.3 10.9 2.3 13.5 7Q14.1 8 13.5 9C10.9 13.7 5.1 13.7 2.5 9Q1.9 8 2.5 7Z';
const pupil = circle(8, 8, 2);

const selectionTop =
  'M3.45 2.3H9.05Q10.2 2.3 10.2 3.45V9.05Q10.2 10.2 9.05 10.2H3.45Q2.3 10.2 2.3 9.05V3.45Q2.3 2.3 3.45 2.3Z';
const selectionBottom =
  'M6.95 5.8H12.55Q13.7 5.8 13.7 6.95V12.55Q13.7 13.7 12.55 13.7H6.95Q5.8 13.7 5.8 12.55V6.95Q5.8 5.8 6.95 5.8Z';

const ICONS: Record<IconName, readonly IconPath[]> = {
  cursor: [
    ['M2.4934 4.7434C1.9334 3.0134 3.0134 1.9334 4.7434 2.4934L12.3434 4.9934C14.1434 5.5934 14.0734 7.6434 12.2434 8.0934L10.3934 8.5434C9.3434 8.7934 8.7934 9.3434 8.5434 10.3934L8.0934 12.2434C7.6434 14.0734 5.5934 14.1434 4.9934 12.3434Z'],
  ],
  marquee: [
    ['M2.3 5.1Q2.3 2.7 4.7 2.7M7 2.7H9M11.3 2.7Q13.7 2.7 13.7 5.1M13.7 7.2V8.8M13.7 10.9Q13.7 13.3 11.3 13.3M9 13.3H7M4.7 13.3Q2.3 13.3 2.3 10.9M2.3 8.8V7.2'],
  ],
  transform: [
    ['M5.3 3.8H10.7M12.2 5.3V10.7M10.7 12.2H5.3M3.8 10.7V5.3'
      + circle(3.8, 3.8, 1.5) + circle(12.2, 3.8, 1.5)
      + circle(12.2, 12.2, 1.5) + circle(3.8, 12.2, 1.5)],
  ],
  hand: [
    ['M5 8.2V4.4C5 2.9 7.2 2.9 7.2 4.4V6.7M7.2 4.4V3.4C7.2 1.85 9.4 1.85 9.4 3.4V6.7M9.4 4.3C9.4 2.8 11.6 2.8 11.6 4.3V7.1M11.6 5.8C11.6 4.4 13.7 4.4 13.7 5.8V8.6C13.7 12 11.8 13.8 8.9 13.8Q6 13.8 4.4 11.5L2.5 8.8C1.6 7.4 3.3 6.2 4.3 7.5L5 8.2'],
  ],
  brush: [
    ['M8.4 4.1L9.5 3C11.9 .6 15.4 4.1 13 6.5L11.9 7.6Z', 'fill'],
    ['M2.4 12.4L2.9 10.1Q3 9.5 3.6 8.9L9.5 3C11.9 .6 15.4 4.1 13 6.5L7.1 12.4Q6.5 13 5.9 13.1L3.6 13.6Q2.1 13.9 2.4 12.4ZM8.4 4.1L11.9 7.6'],
  ],
  line: [
    ['M4.2 11.8L11.8 4.2'],
    [circle(3.2, 12.8, 1.4), 'both'],
    [circle(12.8, 3.2, 1.4), 'both'],
  ],
  eraser: [
    ['M3 10.3Q1.6 8.9 3 7.5L7.5 3Q9 1.5 10.5 3L13 5.5Q14.5 7 13 8.5L8.6 12.9Q8 13.5 7.1 13.5Q6.2 13.5 5.6 12.9ZM5.2 5.3L10.7 10.8M7.1 13.5H13.6'],
  ],
  picker: [
    ['M7.7 5.95L9.45 3.35C11.25 .65 15.35 4.75 12.65 6.55L10.05 8.3Z', 'fill'],
    ['M7.35 5.85L3.65 9.55C3.05 10.15 3.15 10.85 3.15 11.4L2.45 12.6C2.05 13.3 2.7 13.95 3.4 13.55L4.6 12.85C5.15 12.85 5.85 12.95 6.45 12.35L10.15 8.65M6.15 4.65L11.35 9.85M7.7 5.95L9.45 3.35C11.25 .65 15.35 4.75 12.65 6.55L10.05 8.3'],
  ],
  bucket: [
    ['M3.55 6.75C1.8 1.1 5.7 .9 6.25 6.35M6.8 3.5Q7.5 2.8 8.2 3.5L12.1 7.4Q12.8 8.1 12.1 8.8L8.2 12.7Q6.8 14.1 5.4 12.7L2.9 10.2Q1.5 8.8 2.9 7.4Z'],
    ['M12.45 10.35C12 11 11.1 11.75 11.1 12.4A1.35 1.35 0 0 0 13.8 12.4C13.8 11.75 12.9 11 12.45 10.35Z', 'both'],
  ],
  eye: [[eyeOutline], [pupil, 'both']],
  eyeOff: [[eyeOutline], [pupil, 'both'], ['M2.5 2.5L13.5 13.5']],
  plus: [['M8 2.3V13.7M2.3 8H13.7']],
  trash: [
    ['M2.3 4.6H13.7M5.5 4.6Q5.5 2.3 7.5 2.3H8.5Q10.5 2.3 10.5 4.6M3.6 4.6L4 11.1Q4.15 13.7 6.7 13.7H9.3Q11.85 13.7 12 11.1L12.4 4.6M6.7 7.2L6.8 10.8M9.3 7.2L9.2 10.8'],
  ],
  up: [['M8 13.7V2.6M3.2 7L6.7 3.3Q8 1.9 9.3 3.3L12.8 7']],
  down: [['M8 2.3V13.4M3.2 9L6.7 12.7Q8 14.1 9.3 12.7L12.8 9']],
  swap: [
    ['M2.3 5.3H13.5M10.8 2.3L13 4.3Q14 5.3 13 6.3L10.8 8.3M13.7 10.7H2.5M5.2 7.7L3 9.7Q2 10.7 3 11.7L5.2 13.7'],
  ],
  chevron: [['M5.4 2.8L9.9 6.6Q11.5 8 9.9 9.4L5.4 13.2']],
  reset: [
    ['M3 8A5 5 0 1 0 8 3A5.5 5.5 0 0 0 4.2 4.5L3 5.7'],
    ['M3 2.8V5.7H5.9'],
  ],
  selectionNew: [
    ['M4 3H12Q13 3 13 4V12Q13 13 12 13H4Q3 13 3 12V4Q3 3 4 3Z', 'both'],
  ],
  selectionAdd: [
    ['M3.3 2.3H9.2Q10.2 2.3 10.2 3.3V5.8H12.7Q13.7 5.8 13.7 6.8V12.7Q13.7 13.7 12.7 13.7H6.8Q5.8 13.7 5.8 12.7V10.2H3.3Q2.3 10.2 2.3 9.2V3.3Q2.3 2.3 3.3 2.3Z', 'both'],
  ],
  selectionSubtract: [
    ['M3.45 2.3H9.05Q10.2 2.3 10.2 3.45V5.8H6.95Q5.8 5.8 5.8 6.95V10.2H3.45Q2.3 10.2 2.3 9.05V3.45Q2.3 2.3 3.45 2.3Z', 'both'],
    [selectionBottom],
  ],
  selectionIntersect: [
    [selectionTop],
    [selectionBottom],
    ['M6.45 5.8H9.55Q10.2 5.8 10.2 6.45V9.55Q10.2 10.2 9.55 10.2H6.45Q5.8 10.2 5.8 9.55V6.45Q5.8 5.8 6.45 5.8Z', 'both'],
  ],
  lock: [
    ['M5.2 7V5A2.8 2.8 0 0 1 10.8 5V7'],
    ['M3.2 7H12.8V13.4H3.2Z', 'both'],
    ['M8 9.7V11.2'],
  ],
  unlock: [
    ['M5.2 7V5A2.8 2.8 0 0 1 10.8 3.1'],
    ['M3.2 7H12.8V13.4H3.2Z', 'both'],
    ['M8 9.7V11.2'],
  ],
  image: [
    ['M2.3 3.3H13.7V12.7H2.3Z'],
    ['M2.3 10.2L5.8 6.8L8.4 9.2L10.8 7L13.7 9.8'],
    [circle(11.4, 5.6, 0.9), 'both'],
  ],
  copy: [
    ['M5.5 5.5H13.5V13.5H5.5Z'],
    ['M2.5 10.5V2.5H10.5'],
  ],
  sort: [
    ['M2.5 4H11.5'],
    ['M2.5 8H9'],
    ['M2.5 12H6.5'],
  ],
};

export function Icon({ name, size = 16, viewBox = '0 0 16 16' }: { name: IconName; size?: number; viewBox?: string }) {
  return (
    <svg
      width={size} height={size} viewBox={viewBox}
      stroke="currentColor" strokeWidth="1" strokeLinecap="round" strokeLinejoin="round"
      focusable="false" aria-hidden="true"
    >
      {ICONS[name].map(([d, mode = 'stroke']) => (
        <path key={d} d={d} fill={mode === 'stroke' ? 'none' : 'currentColor'} stroke={mode === 'fill' ? 'none' : 'currentColor'} />
      ))}
    </svg>
  );
}
