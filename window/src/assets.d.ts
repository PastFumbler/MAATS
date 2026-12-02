// build.mjs bundles stylesheets imported from code as text.
declare module "*.css" {
  const text: string;
  export default text;
}
