// A completion, including its finally block, belongs to one activation only.
export function createPageRequests() {
  let current: object | null = null;
  return {
    reset() { current = null; },
    begin() {
      if (current) return null;
      const token = {};
      current = token;
      return {
        active: () => token === current,
        finish() {
          if (token !== current) return false;
          current = null;
          return true;
        },
      };
    },
  };
}
