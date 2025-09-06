import { useEffect, useState } from "react";
import { supabase } from "./supabaseClient";

/* =======================
   Seat mapping (absolute grid)
   Grid: 20 kolom total
   - Kiri  : kolom 2..9
   - Aisle : kolom 10..11
   - Kanan : kolom 12..19
   Baris: M=1, L=2, K=3, J=4, I=5, H=6, G=7, F=8, E=9, D=10, C=11
          B=13, A=14 (1 baris kosong untuk spasi)
   ======================= */
type Seat = { id: string; row: number; col: number };

function leftRow(rowLabel: string, rowIndex: number, count: number): Seat[] {
  // isi dari kolom 2 naik ke dalam sebanyak 'count'
  return Array.from({ length: count }, (_, i) => ({
    id: `${rowLabel}${i + 1}`,
    row: rowIndex,
    col: 2 + i,
  }));
}
function rightRow(rowLabel: string, rowIndex: number, startNumber: number, count: number): Seat[] {
  // tempatkan deretan kanan sehingga SELALU berakhir di kolom 19 (outer edge lurus)
  const startCol = 19 - (count - 1); // contoh: 8 kursi -> mulai 12..19, 6 kursi -> 14..19
  return Array.from({ length: count }, (_, i) => ({
    id: `${rowLabel}${startNumber + i}`,
    row: rowIndex,
    col: startCol + i,
  }));
}


// Build semua baris sesuai Excel
const SEATS: Seat[] = [
  // M row (penuh 8 kiri + 8 kanan)
  ...leftRow("M", 1, 8),
  ...rightRow("M", 1, 9, 8), // M9..M16

  // L row
  ...leftRow("L", 2, 8),
  ...rightRow("L", 2, 9, 8),

  // K row
  ...leftRow("K", 3, 8),
  ...rightRow("K", 3, 9, 8),

  // J row
  ...leftRow("J", 4, 8),
  ...rightRow("J", 4, 9, 8),

  // I row (6 kiri + 6 kanan)
  ...leftRow("I", 5, 6),
  ...rightRow("I", 5, 7, 6), // I7..I12

  // H row (6 kiri + 6 kanan)
  ...leftRow("H", 6, 6),
  ...rightRow("H", 6, 7, 6), // H7..H12

  // G row (6 kiri + 6 kanan)
  ...leftRow("G", 7, 6),
  ...rightRow("G", 7, 7, 6), // G7..G12

  // F row (6 kiri + 6 kanan)
  ...leftRow("F", 8, 6),
  ...rightRow("F", 8, 7, 6), // F7..F12

  // E row (5 kiri + 5 kanan)
  ...leftRow("E", 9, 5),
  ...rightRow("E", 9, 6, 5), // E6..E10

  // D row (4 kiri + 4 kanan)
  ...leftRow("D", 10, 4),
  ...rightRow("D", 10, 5, 4), // D5..D8

  // C row (4 kiri + 4 kanan)
  ...leftRow("C", 11, 4),
  ...rightRow("C", 11, 5, 4), // C5..C8

  // Merapat ke C/D: taruh tepat di bawah D (row 12) & A di bawahnya (row 13)
{ id: "B1", row: 10, col: 10 },
{ id: "B2", row: 10, col: 11 },
{ id: "A1", row: 11, col: 10 },
{ id: "A2", row: 11, col: 11 },

];

/* =======================
   APP
   ======================= */
export default function App() {
  const [locked, setLocked] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [customerName, setCustomerName] = useState("");
  const [referralCode, setReferralCode] = useState("");
  const [invoice, setInvoice] = useState<null | {
    id: string;
    customerName: string;
    referralCode?: string;
    seats: string[];
    time: string;
  }>(null);

  // Load from Supabase + (opsional) realtime
  useEffect(() => {
  let mounted = true;

  (async () => {
    const { data } = await supabase.from("seats").select("id, locked");
    if (mounted && data) {
      setLocked(new Set(data.filter((s: any) => s.locked).map((s: any) => s.id as string)));
    }
  })();

  const ch = supabase
    .channel("realtime:seats")
    .on(
      "postgres_changes",
      { schema: "public", table: "seats", event: "*" },
      (p: any) => {
        if ((p.eventType === "INSERT" || p.eventType === "UPDATE") && p.new?.locked && p.new?.id) {
          setLocked((prev) => new Set([...prev, String(p.new.id)]));
        }
      }
    )
    .subscribe();

  return () => {
    mounted = false;
    try { supabase.removeChannel(ch); } catch {}
  };
}, []);


  const toggleSeat = (id: string) => {
    if (locked.has(id)) return;
    setSelected(prev => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  };

 const handleContinue = async () => {
  if (!customerName.trim()) {
    alert("Isi nama dulu");
    return;
  }
  if (selected.size === 0) return;

  const invoiceId = `INV-${Date.now()}`;
  const seatsArr = Array.from(selected);

  // --- 1) Coba RPC (atomic)
  const { data, error } = await supabase.rpc("reserve_seats", {
    seat_ids: seatsArr,
    p_customer_name: customerName,
    p_referral_code: referralCode,
    p_invoice_id: invoiceId,
  });

  if (error) {
    console.error("[reserve_seats RPC ERROR]", { error });
    alert(`Gagal menyimpan (RPC): ${error.message || "lihat console"}`);

    // --- 2) FALLBACK (per-seat upsert) agar tetap bisa dipakai
    const succeeded: string[] = [];
    for (const seat of seatsArr) {
      const { data: row, error: upErr } = await supabase
        .from("seats")
        .update({
          locked: true,
          customer_name: customerName,
          referral_code: referralCode,
          invoice_id: invoiceId,
        })
        .eq("id", seat)
        .eq("locked", false) // hanya kalau masih free
        .select("id")
        .single();

      if (upErr) {
        console.warn("[upsert fallback error]", seat, upErr.message);
        continue;
      }
      if (row?.id) succeeded.push(row.id);
    }

    if (succeeded.length === 0) {
      alert("Tidak ada kursi yang berhasil disimpan.");
      return;
    }

    setLocked((prev) => new Set([...prev, ...succeeded]));
    setInvoice({
      id: invoiceId,
      customerName,
      referralCode,
      seats: succeeded.sort(),
      time: new Date().toLocaleString(),
    });
    setSelected(new Set());
    return;
  }

  // --- 3) Sukses via RPC
  const lockedNow = (data ?? []).map((r: any) => String(r.id));
  if (lockedNow.length !== seatsArr.length) {
    const failed = seatsArr.filter((s) => !lockedNow.includes(s));
    alert(`Sebagian kursi sudah diambil: ${failed.join(", ")}`);
  }

  setLocked((prev) => new Set([...prev, ...lockedNow]));
  setInvoice({
    id: invoiceId,
    customerName,
    referralCode,
    seats: lockedNow.sort(),
    time: new Date().toLocaleString(),
  });
  setSelected(new Set());
};



  const SeatButton = ({ seat }: { seat: Seat }) => {
    const isLocked = locked.has(seat.id);
    const isSelected = selected.has(seat.id);

    let cls =
      "w-9 h-9 flex items-center justify-center rounded text-[11px] font-medium border select-none transition";
    if (isLocked) cls += " bg-gray-400 border-gray-400 text-white cursor-not-allowed";
    else if (isSelected) cls += " bg-blue-600 border-blue-600 text-white";
    else cls += " bg-white border-gray-300 hover:border-blue-500 hover:shadow-sm";

    return (
      <button
        onClick={() => toggleSeat(seat.id)}
        disabled={isLocked}
        className={cls}
        style={{ gridRow: seat.row, gridColumn: seat.col }}
        title={seat.id}
        aria-label={`Seat ${seat.id}`}
      >
        {seat.id}
      </button>
    );
  };

  return (
    <div className="min-h-screen bg-gray-50 flex justify-center p-6">
      <div className="w-full max-w-5xl bg-white rounded-2xl p-6 shadow space-y-6">
        <h1 className="text-2xl font-semibold">Daftar Seat Dialog Antigone DAY 2 (22/9/25)</h1>

        {/* form */}
        <div className="flex gap-4">
          <input
            className="border px-3 py-2 rounded flex-1"
            placeholder="Nama Pemesan"
            value={customerName}
            onChange={(e) => setCustomerName(e.currentTarget.value)}
          />
        <input
            className="border px-3 py-2 rounded flex-1"
            placeholder="Kode Referral"
            value={referralCode}
            onChange={(e) => setReferralCode(e.currentTarget.value)}
          />
        </div>

        {/* grid kursi */}
        <div className="overflow-auto border rounded-2xl p-5 bg-white shadow-sm">
          <div
            className="grid"
            style={{
              gridTemplateColumns: "repeat(20, 28px)", // 20 kolom (atur 28px sesuai selera)
              gridAutoRows: "28px",
              gap: "8px 8px",
              justifyContent: "center",
            }}
          >
            {SEATS.map((s) => (
              <SeatButton key={s.id} seat={s} />
            ))}
          </div>
        </div>

  {/* layar */}
        <div className="mx-auto w-full max-w-xl">
          <div className="h-2 bg-gray-200 rounded" />
          <p className="text-xs text-center mt-1 text-gray-600">LAYAR</p>
        </div>

        {/* footer */}
        <div className="flex justify-between items-center">
          <span className="text-sm">
            Selected: {Array.from(selected).join(", ") || "—"}
          </span>
          <button
            className="bg-black text-white px-4 py-2 rounded disabled:opacity-40"
            disabled={selected.size === 0}
            onClick={handleContinue}
          >
            Continue
          </button>
        </div>

        {/* invoice */}
        {invoice && (
          <div className="border rounded p-4 bg-gray-50">
            <h2 className="font-semibold mb-2">Invoice</h2>
            <p>ID: {invoice.id}</p>
            <p>Waktu: {invoice.time}</p>
            <p>Nama: {invoice.customerName}</p>
            <p>Referral: {invoice.referralCode || "-"}</p>
            <p>Kursi: {invoice.seats.join(", ")}</p>
          </div>
        )}
      </div>
    </div>
  );
}
