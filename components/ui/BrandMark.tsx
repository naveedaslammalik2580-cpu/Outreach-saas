export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 34 34" width={size} height={size}>
      <rect width="34" height="34" rx="10" fill="rgb(var(--color-accent))" />
      <path d="M8 10h18l-4 5h-3v9l-5 3V15H8z" fill="white" />
      <path d="M23 20h5l-4 5h-5z" fill="#ffca58" />
    </svg>
  )
}
