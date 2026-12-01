'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';

// Cursor pagination over endpoints returning { [key]: [...], hasMore }.
export function usePaged(path, key, { limit = 25, params = {}, refreshKey } = {}) {
  const [items, setItems] = useState([]);
  const [extra, setExtra] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const query = new URLSearchParams({ limit: String(limit), ...params }).toString();
  const reqId = useRef(0);

  const load = useCallback(async (before) => {
    const id = ++reqId.current;
    setLoading(true);
    setError(null);
    try {
      const data = await api(`${path}?${query}${before ? `&before=${before}` : ''}`);
      if (id !== reqId.current) return;
      setItems((prev) => (before ? [...prev, ...data[key]] : data[key]));
      setHasMore(Boolean(data.hasMore));
      setExtra(data);
    } catch (err) {
      if (id === reqId.current) setError(err.message);
    } finally {
      if (id === reqId.current) setLoading(false);
    }
  }, [path, key, query]);

  useEffect(() => { load(null); }, [load, refreshKey]);

  const loadMore = () => {
    const last = items[items.length - 1];
    if (last) load(last.id);
  };

  return { items, extra, hasMore, loading, error, loadMore, reload: () => load(null) };
}
