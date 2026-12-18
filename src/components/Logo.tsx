// The SMALearn mark: a learner over an open book. Drawn in currentColor, so it
// takes the colour of whatever it sits in.
export function Mark({ title }: { title?: string }) {
  return (
    <svg viewBox="0 0 100 100" fill="none" stroke="currentColor" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" role={title ? "img" : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <circle cx="50" cy="20" r="9" />
      <path d="M50 50 C40 42 25 40 10 42 V80 C25 78 40 80 50 88 C60 80 75 78 90 80 V42 C75 40 60 42 50 50 Z" />
      <path d="M50 50 V88" />
    </svg>
  );
}

export const Wordmark = () => <><Mark />SMALearn</>;
