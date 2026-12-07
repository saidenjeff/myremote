interface MyRemoteLogoProps {
  size?: 'sm' | 'md';
}

export function MyRemoteLogo({ size = 'md' }: MyRemoteLogoProps) {
  const iconDim = size === 'sm' ? 'w-7 h-7' : 'w-8 h-8';
  const textClass = size === 'sm' ? 'text-base' : 'text-lg';

  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap shrink-0 select-none">
      <svg
        viewBox="0 0 32 32"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className={iconDim}
        aria-hidden="true"
      >
        <rect width="32" height="32" rx="8" fill="#0F172A" />
        <rect
          x="6.5"
          y="8"
          width="19"
          height="13"
          rx="2.5"
          stroke="#FFFFFF"
          strokeWidth="2"
        />
        <path
          d="M12.5 24.5H19.5"
          stroke="#FFFFFF"
          strokeWidth="2"
          strokeLinecap="round"
        />
        <path
          d="M13 14.5L16 11.5L19 14.5"
          stroke="#60A5FA"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M16 12V17.5"
          stroke="#60A5FA"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
      <span className={`${textClass} font-bold tracking-tight text-[#0F172A] font-[var(--font-display)]`}>
        MyRemote
      </span>
    </span>
  );
}
