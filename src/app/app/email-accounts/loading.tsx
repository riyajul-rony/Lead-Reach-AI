export default function EmailAccountsLoading() {
  return (
    <div className="mx-auto max-w-6xl space-y-6 animate-pulse">
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
        <div className="space-y-2">
          <div className="h-4 w-36 bg-bgSubtle rounded" />
          <div className="h-8 w-56 bg-bgSubtle rounded" />
          <div className="h-4 w-80 bg-bgSubtle rounded" />
        </div>
        <div className="h-9 w-40 bg-bgSubtle rounded-lg" />
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-20 bg-bgSubtle rounded-xl border border-border" />
        ))}
      </div>
      <div className="h-80 bg-bgSubtle rounded-xl border border-border" />
    </div>
  );
}
