export function createSidebarCounter(rpc, setCount) {
  let version = 0;
  return {
    async refresh(location) {
      const request = ++version;
      setCount(undefined);
      if (!location?.directory) return;
      try {
        const view = await rpc.list({}, { location });
        if (request === version) setCount(view.toolkitSkillCount);
      } catch {
        if (request === version) setCount(undefined);
      }
    },
    dispose() { version++; },
  };
}
