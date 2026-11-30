import coreWebVitals from "eslint-config-next/core-web-vitals";
import typescript from "eslint-config-next/typescript";

// eslint-config-next 16 ships native flat configs; the FlatCompat shim the
// Next 15 setup needed no longer loads them.
const config = [
  ...coreWebVitals,
  ...typescript,
  {
    // New in eslint-plugin-react-hooks 7 (via eslint-config-next 16) and
    // aimed at the React Compiler. The existing load-in-effect and ref
    // patterns they flag work correctly; keep them visible as warnings
    // rather than block on rewriting ~50 call sites.
    rules: {
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/refs": "warn",
      "react-hooks/purity": "warn",
    },
  },
  {
    ignores: [".next/**", ".open-next/**", ".wrangler/**", "node_modules/**"],
  },
];

export default config;
