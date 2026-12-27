export function PretzelMark({ className }: { className: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 800 740"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M143 682C200 640 240 610 280 562C330 505 372 470 405 410C470 310 470 225 405 165C340 115 270 87 210 87C130 87 75 145 75 230C75 320 160 450 250 560C300 610 350 650 400 650C450 650 500 610 550 560C640 450 726 320 726 230C726 145 670 87 590 87C530 87 460 115 396 165C330 225 330 310 396 410C428 470 470 505 520 562C560 610 600 640 658 682"
        stroke="currentColor"
        strokeWidth="76"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <PretzelMark className="brand-mark__symbol" />
      <span className="brand-mark__copy">
        <strong className="brand-mark__name">Güteli</strong>
        <span className="brand-mark__bakery">Bakery</span>
      </span>
    </span>
  );
}
