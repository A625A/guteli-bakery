const paths = {
  bag: (
    <>
      <path d="M7 11h18l-1.5 15h-15L7 11Z" />
      <path d="M12 12V9a4 4 0 0 1 8 0v3" />
    </>
  ),
  calendar: (
    <>
      <rect x="5" y="7" width="22" height="20" rx="3" />
      <path d="M10 4v6M22 4v6M5 14h22" />
    </>
  ),
  chat: <path d="M6 24.5 7.6 20A10 10 0 1 1 12 24.3L6 24.5Z" />,
} as const;

export function StoreIcon({ name }: { name: keyof typeof paths }) {
  return (
    <svg
      className="store-icon"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {paths[name]}
    </svg>
  );
}
