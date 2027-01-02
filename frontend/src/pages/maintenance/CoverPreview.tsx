const LOGO_CODES = ["HC", "2990", "CONNECT", "HK", "CONTS", "HR"];

type Props = { systemCode: string | null; systemName: string | null; planned: string | null; back: string | null; note: string };

// Drawn with the colours, words and order of the real notices, which are the same in every system, by day and by night.
export function CoverPreview({ systemCode, systemName, planned, back, note }: Props) {
  // "Sun 10 Jan, 12:30 am": the day stands above the time, as on the real one.
  const [backTime, backDay] = (back ?? "").split(", ").reverse();
  const logoCode = systemCode?.replace("-TEST", "") ?? "";
  return (
    <div className="space-y-3">
      {planned && (
        <div className="flex items-center justify-between gap-3 rounded-md bg-[#f6efd9] px-3.5 py-2.5 text-meta leading-normal text-[#4f370d]">
          <p className="min-w-0"><b className="block">Maintenance on {planned}.</b> The system cannot be used then. Please finish your work before it starts.</p>
          <span className="shrink-0 rounded-md border border-[#8a6a2a] px-2.5 py-1 font-semibold">OK</span>
        </div>
      )}
      <div className="flex max-w-[320px] flex-col gap-4 rounded-md bg-[#13201c] px-5 py-5 text-body leading-normal text-[#e7eae4] [overflow-wrap:anywhere]">
        <p className="flex items-center gap-2.5 font-semibold">
          {LOGO_CODES.includes(logoCode) && <img src={`/system-logos/${logoCode}.png`} alt="" width={32} height={32} className="h-8 w-8 rounded-[7px]" />}
          {systemName ?? "Name of the system"}
        </p>
        <p className="mt-4 text-[clamp(18px,6vw,28px)] font-bold leading-tight text-white">Under maintenance</p>
        {back && (
          <div className="border-y border-[#40504a] py-3.5 text-[#c4ccc1]">
            Back around
            {backDay && <strong className="block text-[16px] font-semibold text-[#d8a85a]">{backDay}</strong>}
            <strong className="block text-[36px] font-semibold leading-tight text-[#d8a85a]">{backTime}</strong>
          </div>
        )}
        {note && <p>{note}</p>}
        <p>This page opens by itself when it is ready. No need to refresh.</p>
        <p className="font-semibold text-white">What you typed is still here. Please keep this page open.</p>
        <p className="mt-4 text-meta text-[#b4bdb2] underline underline-offset-2">Tester</p>
      </div>
    </div>
  );
}
