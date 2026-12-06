import { createContext, useCallback, useContext, useMemo, useState } from 'react';

const Ctx = createContext(null);
export const useCart = () => useContext(Ctx);

// One stall per tray. `lines` maps itemId -> { item, qty }.
export function CartProvider({ children }) {
  const [vendorId, setVendorId] = useState(null);
  const [lines, setLines] = useState({});

  const setQty = useCallback((vid, item, qty) => {
    setLines((prev) => {
      const base = vendorId !== null && vendorId !== vid ? {} : prev; // switching stalls starts a new tray
      const next = { ...base };
      if (qty <= 0) delete next[item.id]; else next[item.id] = { item, qty };
      return next;
    });
    setVendorId(vid);
  }, [vendorId]);

  const remove = useCallback((itemId) => setLines((prev) => { const n = { ...prev }; delete n[itemId]; return n; }), []);
  const clear = useCallback(() => { setLines({}); setVendorId(null); }, []);

  const value = useMemo(() => {
    const list = Object.values(lines);
    return {
      vendorId,
      lines: list,
      count: list.reduce((s, l) => s + l.qty, 0),
      total: list.reduce((s, l) => s + Number(l.item.price) * l.qty, 0),
      qtyOf: (id) => lines[id]?.qty || 0,
      setQty, remove, clear,
    };
  }, [vendorId, lines, setQty, remove, clear]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
