export function BrandTitle() {
  return (
    <span className="inline-flex items-center gap-2 font-semibold tracking-tight">
      <img
        src="/isologo.png"
        alt="signalFSM"
        className="h-6 w-6 rounded-md object-contain"
      />
      <span>signalFSM</span>
      <span className="rounded-full border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-[11px] font-mono font-medium text-indigo-500 dark:text-indigo-400">
        v0.1.0
      </span>
    </span>
  );
}

