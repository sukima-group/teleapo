// テストでは、本物の GAS（script.google.com）へ、どの経路でもつながない（v131）。
// エンジンは、起動の5秒後と10分ごとに、会社の休業の日を GAS へ読みに行く。GAS の URL は初期の設定に入っているため、
// 長いテストや GitHub Actions では、本物のサーバーへ読みに行っていた（読むだけの要求。返事が来るかどうかで、結果も変わっていた）。
const real = globalThis.fetch;
export const blockedGas = [];
globalThis.fetch = (input, init) => {
  const url = typeof input === 'string' ? input : String((input && input.url) || input);
  if (/^https?:\/\/([\w-]+\.)*(script\.google\.com|script\.googleusercontent\.com)([/:?#]|$)/i.test(url)) {
    blockedGas.push(url.slice(0, 60));
    return Promise.reject(new Error('テストでは、本物の GAS へつなぎません'));
  }
  return real(input, init);
};
