type LogoMarkProps = {
  size?: number;
  className?: string;
  title?: string;
};

/**
 * ShotStack mark — three stacked planes converging into one lime winner.
 * Ink planes on paper, acid-lime for the single settling shot.
 */
export function LogoMark({ size = 28, className = '', title }: LogoMarkProps) {
  return (
    <svg
      aria-hidden={title ? undefined : true}
      aria-label={title}
      className={className}
      height={size}
      role={title ? 'img' : undefined}
      viewBox="0 0 32 32"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <polygon points="16,2.5 29.5,9.5 16,16.5 2.5,9.5" fill="#e9e2d2" stroke="#b9b09a" strokeWidth="1" />
      <polygon points="16,9 29.5,16 16,23 2.5,16" fill="#d8d0be" stroke="#a99f88" strokeWidth="1" />
      <polygon points="16,15.5 29.5,22.5 16,29.5 2.5,22.5" fill="#141100" />
      <polygon points="16,18.4 22.6,21.9 16,25.4 9.4,21.9" fill="#c8fa00" />
    </svg>
  );
}