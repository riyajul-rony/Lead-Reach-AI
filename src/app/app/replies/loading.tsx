export default function RepliesLoading() {
  return (
    <div className="mx-auto max-w-5xl space-y-6 pb-16 animate-pulse">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-2">
          <div className="h-8 w-56 rounded bg-bgSubtle" />
          <div className="h-4 w-80 rounded bg-bgSubtle" />
        </div>
        <div className="h-9 w-32 rounded-md bg-bgSubtle" />
      </div>

      <div className="flex items-center justify-between gap-3">
        <div className="flex gap-2 flex-wrap">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} className="h-8 w-24 rounded-lg bg-bgSubtle" />
          ))}
        </div>
        <div className="h-8 w-44 rounded-md bg-bgSubtle" />
      </div>

      <div className="rounded-xl border border-border bg-surface divide-y divide-border">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="p-5 flex items-center justify-between gap-4">
            <div className="space-y-2 flex-1">
              <div className="h-4 w-64 rounded bg-bgSubtle" />
              <div className="h-3 w-48 rounded bg-bgSubtle" />
              <div className="h-3 w-full max-w-lg rounded bg-bgSubtle" />
            </div>
            <div className="h-8 w-28 rounded-md bg-bgSubtle" />
          </div>
        ))}
      </div>
    </div>
  );
}
