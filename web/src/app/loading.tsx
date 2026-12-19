export default function Loading() {
  return (
    <div className="space-y-4 max-w-[1440px] mx-auto animate-pulse">
      <div className="h-1 w-full bg-[#242424] overflow-hidden">
        <div className="h-full w-1/3 bg-[#f05a1f]" />
      </div>
      <div className="h-7 w-40 bg-[#1f1f1f]" />
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="h-20 bg-[#161616] border border-[#262626]" />
        ))}
      </div>
      <div className="h-72 bg-[#161616] border border-[#262626]" />
    </div>
  );
}
