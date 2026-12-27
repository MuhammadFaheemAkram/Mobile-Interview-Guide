import Prism from 'prismjs';
import 'prismjs/components/prism-clike';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-dart';
import 'prismjs/components/prism-swift';
import 'prismjs/components/prism-kotlin';
import 'prismjs/components/prism-objectivec';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-groovy';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-markup';
import 'prismjs/components/prism-ruby';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-diff';
import 'prismjs/components/prism-graphql';
import 'prismjs/components/prism-toml';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-docker';
import 'prismjs/components/prism-nginx';
import 'prismjs/components/prism-ini';
import 'prismjs/components/prism-http';
import 'prismjs/components/prism-hcl';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-promql';

const ALIASES: Record<string, string> = {
  sh: 'bash',
  shell: 'bash',
  zsh: 'bash',
  console: 'bash',
  yml: 'yaml',
  kt: 'kotlin',
  kts: 'kotlin',
  objc: 'objectivec',
  'objective-c': 'objectivec',
  js: 'javascript',
  ts: 'typescript',
  html: 'markup',
  xml: 'markup',
  plist: 'markup',
  gradle: 'groovy',
  'c++': 'cpp',
  cxx: 'cpp',
  py: 'python',
  python3: 'python',
  dockerfile: 'docker',
  systemd: 'ini',
  env: 'bash',
  terraform: 'hcl',
  tf: 'hcl',
};

const NAMES: Record<string, string> = {
  dart: 'Dart',
  swift: 'Swift',
  kotlin: 'Kotlin',
  objectivec: 'Objective-C',
  java: 'Java',
  typescript: 'TypeScript',
  tsx: 'TSX',
  javascript: 'JavaScript',
  jsx: 'JSX',
  yaml: 'YAML',
  json: 'JSON',
  bash: 'Shell',
  markup: 'XML',
  ruby: 'Ruby',
  sql: 'SQL',
  diff: 'Diff',
  groovy: 'Groovy',
  graphql: 'GraphQL',
  cpp: 'C++',
  toml: 'TOML',
  python: 'Python',
  docker: 'Dockerfile',
  nginx: 'Nginx',
  ini: 'INI',
  http: 'HTTP',
  hcl: 'HCL',
  go: 'Go',
  promql: 'PromQL',
  text: 'Text',
};

export function resolveLanguage(language: string): string {
  const lower = language.toLowerCase();
  return ALIASES[lower] ?? lower;
}

export function languageName(language: string): string {
  return NAMES[language] ?? language.toUpperCase();
}

export function highlight(code: string, language: string): string | null {
  const grammar = Prism.languages[language];
  if (!grammar) return null;
  return Prism.highlight(code, grammar, language);
}
