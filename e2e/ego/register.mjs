// Node가 `.ts`를 바로 실행하게 하는 최소 resolve hook.
//
// Node의 type stripping은 `./types` 같은 확장자 없는 상대 import를 풀지 못한다.
// `src/shared`와 `e2e/support`가 그렇게 import하므로, 같은 코드를 CLI에서 재사용하려면
// 확장자를 붙여 주는 hook이 필요하다. 의존성을 늘리지 않으려고 tsx를 쓰지 않는다.
//
// usage: node --import ./e2e/ego/register.mjs e2e/ego/<script>.ts
import { existsSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

function isFile(path) {
  return existsSync(path) && statSync(path).isFile();
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (!/^\.\.?\//u.test(specifier) || /\.[cm]?[jt]s$/u.test(specifier) || context.parentURL === undefined) {
      return nextResolve(specifier, context);
    }

    const base = new URL(specifier, context.parentURL);

    for (const suffix of [".ts", "/index.ts"]) {
      const candidate = new URL(`${base.href}${suffix}`);

      if (isFile(fileURLToPath(candidate))) {
        return nextResolve(candidate.href, context);
      }
    }

    return nextResolve(specifier, context);
  }
});
