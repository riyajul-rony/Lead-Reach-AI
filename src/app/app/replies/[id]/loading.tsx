export default function ReplyConversationLoading() {
  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16 animate-pulse">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="h-8 w-28 rounded-md bg-bgSubtle" />
          <div className="h-6 w-64 rounded bg-bgSubtle" />
        </div>
        <div className="h-8 w-36 rounded-md bg-bgSubtle" />
      </div>

      <div className="rounded-xl border border-border bg-surface p-4 grid gap-4 sm:grid-cols-3">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="space-y-2">
            <div className="h-3 w-20 rounded bg-bgSubtle" />
            <div className="h-4 w-40 rounded bg-bgSubtle" />
            <div className="h-3 w-32 rounded bg-bgSubtle" />
          </div>
        ))}
      </div>

      <div className="space-y-3">
        {Array.from({ length: 2 }).map((_, i) => (
          <div key={i} className="rounded-xl border border-border bg-surface p-5 space-y-3">
            <div className="h-4 w-56 rounded bg-bgSubtle" />
            <div className="h-24 w-full rounded bg-bgSubtle" />
          </div>
        ))}
      </div>
    </div>
  );
}
