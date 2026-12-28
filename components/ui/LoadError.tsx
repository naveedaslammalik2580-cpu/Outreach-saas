export function LoadError({ subject, retry }: { subject: string; retry: () => void }) {
  return (
    <div role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-danger/20 bg-danger/5 px-4 py-3 text-sm">
      <span className="text-danger">Could not load {subject}.</span>
      <button type="button" onClick={retry} className="rounded-lg px-2 py-1 font-semibold text-accent hover:underline">Try again</button>
    </div>
  )
}
