import { useEffect, useRef } from 'react';

// Only the answer to the latest request may change a screen
// (docs/ENGINEERING-STANDARDS.md §4). On a busy station PC answers can arrive
// out of order: press Previous month twice and November's late answer would
// land under "October". Each load takes a ticket; an answer whose ticket is no
// longer the latest (or arrives after the screen closed) is dropped.
//
//   const latest = useLatestRequest();
//   async function load() {
//     const current = latest();
//     const res = await getThing(month);
//     if (!current()) return;
//     setThing(res.data.data);
//   }
export function useLatestRequest() {
  const counter = useRef(0);
  useEffect(() => () => { counter.current += 1; }, []);
  return () => {
    counter.current += 1;
    const ticket = counter.current;
    return () => ticket === counter.current;
  };
}
