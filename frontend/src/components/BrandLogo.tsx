import React from 'react';

interface BrandLogoProps {
  variant?: 'dark' | 'light';
  markOnly?: boolean;
  className?: string;
}

/**
 * Unified inline SVG Ragentric brand logo component.
 * Matches the landing page architectural R-node mark + wordmark across dark and light surfaces.
 */
export const BrandLogo: React.FC<BrandLogoProps> = ({
  variant = 'light',
  markOnly = false,
  className = '',
}) => {
  const strokeColor = variant === 'dark' ? '#FFFFFF' : '#11131E';

  if (markOnly) {
    return (
      <span className={`inline-flex items-center select-none ${className}`}>
        <svg
          className="h-8 w-8 shrink-0"
          viewBox="0 0 64 64"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          aria-hidden="true"
        >
          <line x1="18" y1="14" x2="18" y2="50" stroke={strokeColor} strokeWidth="5" strokeLinecap="round" />
          <path
            d="M18 14H34C42.8366 14 50 20.4919 50 28.5C50 36.5081 42.8366 43 34 43H18"
            stroke={strokeColor}
            strokeWidth="5"
            strokeLinecap="round"
          />
          <line x1="32" y1="43" x2="49" y2="52" stroke={strokeColor} strokeWidth="5" strokeLinecap="round" />
          <circle cx="18" cy="14" r="5" fill={strokeColor} />
          <circle cx="18" cy="50" r="5" fill={strokeColor} />
          <circle cx="50" cy="52" r="6" fill="#FF5A36" />
        </svg>
      </span>
    );
  }

  return (
    <span className={`inline-flex items-center select-none ${className}`}>
      <svg
        className="h-7 w-auto shrink-0 sm:h-8"
        viewBox="0 0 236 64"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-label="Ragentric"
      >
        <line x1="16" y1="12" x2="16" y2="52" stroke={strokeColor} strokeWidth="5.2" strokeLinecap="round" />
        <path
          d="M16 12H33C42.3888 12 50 18.7157 50 27C50 35.2843 42.3888 42 33 42H16"
          stroke={strokeColor}
          strokeWidth="5.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <line x1="31" y1="42" x2="50" y2="54" stroke={strokeColor} strokeWidth="5.2" strokeLinecap="round" />
        <circle cx="16" cy="12" r="5.5" fill={strokeColor} />
        <circle cx="16" cy="52" r="5.5" fill={strokeColor} />
        <circle cx="51" cy="54" r="6.2" fill="#FF5A36" />
        <text
          x="65"
          y="48"
          fill={strokeColor}
          fontFamily="'Plus Jakarta Sans', sans-serif"
          fontWeight="800"
          fontSize="35"
          letterSpacing="-1.2"
        >
          agentric
        </text>
      </svg>
    </span>
  );
};
