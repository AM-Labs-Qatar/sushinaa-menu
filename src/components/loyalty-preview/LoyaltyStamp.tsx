export function LoyaltyStamp({ filled }: { filled: boolean }) {
  return (
    <span className={`loyalty-stamp${filled ? " is-filled" : ""}`} aria-hidden="true">
      {filled ? (
        <svg viewBox="0 0 16 16" focusable="false">
          <path
            d="M3.4 8.3 6.5 11.2 12.6 4.8"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      ) : null}
    </span>
  );
}
