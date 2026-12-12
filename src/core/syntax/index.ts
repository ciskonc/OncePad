// ============================================================================
// core/syntax/index.ts —— 声明式语法包（设计书 §10 / M5）
//
// M0a：占位。M5 落地：L0 语法包 schema 解析 → 注册为 markdown-it 规则，
// 含 ReDoS 双重防护（§10.3：安装期静态扫描 + 运行期 Worker 熔断）。
// M0a 不引入任何依赖、不注册任何规则（编辑器与渲染管线行为不变）。
// ============================================================================

/** L0 声明式语法包的最小形状（§10.2 schema 草案；M5 细化） */
export interface SyntaxPackage {
  id: string
  name: string
  version: string
  /** 块容器 / 行内语法的声明式规则（M5 定义具体 schema） */
  rules: unknown[]
}

/** 语法包注册入口占位（M5 实现；现在调用为 no-op） */
export function registerSyntaxPackage(_pkg: SyntaxPackage): void {
  // M5：schema 校验 → markdown-it 规则注册 → ReDoS 护栏
}