/**
 * The small breaks to try in one app file: its text goes in, a list of
 * { line, start, end, text, what, whole } comes out. Each swaps the characters
 * from `start` to `end` for `text`. `whole` is where the expression it is part
 * of starts and ends, to mark it and see whether a test runs it.
 */
const acorn = require('acorn');
const walk = require('acorn-walk');

const OPPOSITE = {
  '<': '>=',
  '>': '<=',
  '<=': '>',
  '>=': '<',
  '===': '!==',
  '!==': '===',
  '==': '!=',
  '!=': '==',
  '+': '-',
  '-': '+',
  '*': '/',
  '/': '*',
  '&&': '||',
  '||': '&&',
};
const CAN_GO = new Set([
  'AssignmentExpression',
  'AwaitExpression',
  'CallExpression',
  'UpdateExpression',
]);

const isText = (node) =>
  node.type === 'TemplateLiteral' ||
  (node.type === 'Literal' && typeof node.value === 'string');

function breaksIn(source) {
  const ast = acorn.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
  });
  const found = [];
  const add = (node, start, end, text, what) =>
    found.push({
      line: acorn.getLineInfo(source, start).line,
      start,
      end,
      text,
      what,
      whole: [node.start, node.end],
    });
  const code = (node) => source.slice(node.start, node.end);
  const operatorAt = (node) => source.indexOf(node.operator, node.left.end);

  walk.simple(ast, {
    BinaryExpression(node) {
      const other = OPPOSITE[node.operator];
      if (!other || isText(node.left) || isText(node.right)) return;
      const start = operatorAt(node);
      const what = `${node.operator} made ${other}`;
      add(node, start, start + node.operator.length, other, what);
    },
    LogicalExpression(node) {
      const other = OPPOSITE[node.operator];
      if (!other) return; // ?? only fills in a missing value
      const text = `((${code(node.left)}) ${other} (${code(node.right)}))`;
      add(node, node.start, node.end, text, `${node.operator} made ${other}`);
    },
    Literal(node) {
      if (typeof node.value !== 'boolean') return;
      const text = String(!node.value);
      add(node, node.start, node.end, text, `${node.value} made ${text}`);
    },
    ExpressionStatement(node) {
      if (!CAN_GO.has(node.expression.type)) return;
      if (code(node).startsWith('console.')) return;
      add(node.expression, node.start, node.end, ';', 'taken out');
    },
    ConditionalExpression({ test }) {
      add(
        test,
        test.start,
        test.end,
        `!(${code(test)})`,
        '? made its opposite',
      );
    },
    IfStatement({ test }) {
      add(
        test,
        test.start,
        test.end,
        `!(${code(test)})`,
        'if made its opposite',
      );
    },
  });
  return found;
}

module.exports = { breaksIn };
