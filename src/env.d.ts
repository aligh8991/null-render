declare module "*.py?raw" { const source: string; export default source; }
interface ImportMetaEnv { readonly PROD: boolean; readonly BASE_URL: string }
interface ImportMeta { readonly env: ImportMetaEnv }
declare module "*.css";
