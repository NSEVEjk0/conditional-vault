type LogoMarkProps = {
  size?: number;
  className?: string;
  title?: string;
};

/**
 * ShotStack mark — three stacked planes converging into one emerald winner.
 * Monochrome-until-the-winner, so the "one of many settles" reading survives at 16px.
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
      <defs>
        <linearGradient id="ss-winning" x1="4" y1="20" x2="28" y2="29" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="#38f2bb" />
          <stop offset="1" stopColor="#0fbf8b" />
        </linearGradient>
      </defs>
      <polygon points="16,2.5 29.5,9.5 16,16.5 2.5,9.5" fill="#1a1a22" stroke="#33333f" strokeWidth="1" />
      <polygon points="16,9 29.5,16 16,23 2.5,16" fill="#14141b" stroke="#2c2c37" strokeWidth="1" />
      <polygon points="16,15.5 29.5,22.5 16,29.5 2.5,22.5" fill="url(#ss-winning)" />
    </svg>
  );
}