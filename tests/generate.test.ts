import { describe, expect, it } from 'vitest';
import {
  AnswerParseError,
  buildQuestionMessages,
  extractJsonObject,
  fillCodeTemplate,
  gapNumbersFromTemplate,
  hasGapTemplate,
  parseAnswerText
} from '../src/main/ai/generate';
import { makeQuestion } from './fixtures';

describe('extractJsonObject', () => {
  it('parses plain JSON and fenced JSON', () => {
    expect(extractJsonObject('{"answer":"A"}')).toEqual({ answer: 'A' });
    expect(extractJsonObject('```json\n{"answer":"B","code":"int main(){}"}\n```')).toEqual({
      answer: 'B',
      code: 'int main(){}'
    });
  });

  it('finds the first balanced JSON object inside prose', () => {
    const raw = '思考一下 {不是JSON} 然后答案如下：\n{"answer":"A","warnings":["注意 {x}"]}\n希望有帮助';
    expect(extractJsonObject(raw)).toEqual({ answer: 'A', warnings: ['注意 {x}'] });
  });

  it('throws a readable error when no JSON exists', () => {
    expect(() => extractJsonObject('答案就是 A')).toThrow(AnswerParseError);
  });
});

describe('parseAnswerText: choice questions', () => {
  const single = makeQuestion({ type: 'single-choice' });
  const multiple = makeQuestion({ type: 'multiple-choice', contentText: '多选' });

  it('normalizes letters and preserves order of options', () => {
    const parsed = parseAnswerText(multiple, '{"answers":["c","A"],"explanation":"略"}');
    expect(parsed.answers).toEqual(['C', 'A']);
    expect(parsed.answer).toBe('CA');
    expect(parsed.explanation).toBe('略');
  });

  it('extracts letters from verbose answers and option text', () => {
    const parsed = parseAnswerText(single, '{"answer":"B. 选项乙"}');
    expect(parsed.answers).toEqual(['B']);
    expect(parseAnswerText(single, '{"answers":["选项丙"]}').answers).toEqual(['C']);
  });

  it('takes the first answer with a warning when a single-choice model returns several', () => {
    const parsed = parseAnswerText(single, '{"answers":["A","C"]}');
    expect(parsed.answers).toEqual(['A']);
    expect(parsed.warnings.join(' ')).toContain('多个选项');
  });

  it('ignores letters outside the question options', () => {
    const twoOption = makeQuestion({ options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }] });
    const parsed = parseAnswerText(twoOption, '{"answers":["D","B"]}');
    expect(parsed.answers).toEqual(['B']);
    expect(parsed.warnings.join(' ')).toContain('不在题目选项');
  });

  it('rejects answers without any usable letter', () => {
    expect(() => parseAnswerText(single, '{"answer":"不知道"}')).toThrow(AnswerParseError);
  });
});

describe('parseAnswerText: true/false', () => {
  const q = makeQuestion({ type: 'true-false', options: [], contentText: '判断正误。' });

  it.each([
    ['正确', '对'],
    ['true', '对'],
    ['√', '对'],
    ['错误', '错'],
    ['F', '错'],
    ['×', '错']
  ])('normalizes %s to %s', (input, expected) => {
    const parsed = parseAnswerText(q, JSON.stringify({ answers: [input] }));
    expect(parsed.answers).toEqual([expected]);
    expect(parsed.answer).toBe(expected);
  });

  it('warns on non-standard values', () => {
    const parsed = parseAnswerText(q, '{"answers":["看情况"]}');
    expect(parsed.answers).toEqual(['看情况']);
    expect(parsed.warnings.join(' ')).toContain('不是标准');
  });
});

describe('parseAnswerText: fill blanks', () => {
  const q = makeQuestion({ type: 'fill-blank', blankCount: 2, options: [], contentText: '___ 和 ___' });

  it('strips numbering prefixes and splits answer lines', () => {
    const parsed = parseAnswerText(q, '{"answers":["第1空：栈","空2. 队列"]}');
    expect(parsed.answers).toEqual(['栈', '队列']);
    expect(parsed.answer).toBe('栈\n队列');
    expect(parsed.warnings).toEqual([]);
  });

  it('falls back to answer when answers is absent', () => {
    const parsed = parseAnswerText(q, '{"answer":"(1) 哈希表\\n(2) 链表"}');
    expect(parsed.answers).toEqual(['哈希表', '链表']);
  });

  it('warns and truncates extra blanks', () => {
    const parsed = parseAnswerText(q, '{"answers":["a","b","c"]}');
    expect(parsed.answers).toEqual(['a', 'b']);
    expect(parsed.warnings.join(' ')).toContain('已保留前 2 个');
  });

  it('warns when fewer blanks are returned', () => {
    const parsed = parseAnswerText(q, '{"answers":["只有一空"]}');
    expect(parsed.answers).toEqual(['只有一空']);
    expect(parsed.warnings.join(' ')).toContain('只返回了 1 个答案');
  });

  it('rejects empty answers', () => {
    expect(() => parseAnswerText(q, '{"answers":[]}')).toThrow(AnswerParseError);
  });
});

describe('parseAnswerText: code questions', () => {
  const q = makeQuestion({
    type: 'programming',
    title: '两数之和',
    delivery: 'cpp',
    options: [],
    contentText: '输入两个整数，输出它们的和。'
  });

  it('strips markdown fences from code', () => {
    const parsed = parseAnswerText(
      q,
      JSON.stringify({
        code: '```cpp\n#include <iostream>\nint main(){int a,b;std::cin>>a>>b;std::cout<<a+b;}\n```',
        explanation: '读入后相加'
      })
    );
    expect(parsed.code.startsWith('#include <iostream>')).toBe(true);
    expect(parsed.code).not.toContain('```');
    expect(parsed.explanation).toBe('读入后相加');
  });

  it('moves code found in answer into the code field', () => {
    const parsed = parseAnswerText(q, '{"answer":"#include <bits/stdc++.h>\\nint main(){}"}');
    expect(parsed.code).toContain('int main()');
    expect(parsed.answer).toBe('');
  });

  it('rejects responses without code', () => {
    expect(() => parseAnswerText(q, '{"answer":"不会写"}')).toThrow('模型没有返回 C++ 代码');
  });
});

describe('parseAnswerText: text questions', () => {
  it('uses answers joined when answer is empty', () => {
    const q = makeQuestion({ type: 'short-answer', options: [], contentText: '简述栈和队列的区别。' });
    const parsed = parseAnswerText(q, '{"answers":["栈后进先出","队列先进先出"]}');
    expect(parsed.answer).toBe('栈后进先出\n队列先进先出');
  });

  it('throws for empty text answers', () => {
    const q = makeQuestion({ type: 'calculation', options: [] });
    expect(() => parseAnswerText(q, '{"answer":"  "}')).toThrow(AnswerParseError);
  });
});

describe('parseAnswerText: file-upload questions', () => {
  const upload = makeQuestion({ type: 'file-upload', delivery: 'zip', contentText: '提交源代码与说明文档', options: [] });

  it('normalizes relative paths, keeps valid files and warns about skipped entries', () => {
    const raw = JSON.stringify({
      answer: '',
      explanation: '说明',
      files: [
        { path: './src\\main.cpp', content: 'int main() { return 0; }' },
        { path: 'docs/README.md', content: '# 使用说明' },
        { path: 'docs/README.md', content: '重复文件' },
        { path: 'empty.txt', content: '   ' },
        { path: '../escape.txt', content: '越界' },
        { path: 'C:/absolute.txt', content: '绝对路径' }
      ]
    });
    const parsed = parseAnswerText(upload, raw);
    expect(parsed.files).toEqual([
      { path: 'src/main.cpp', content: 'int main() { return 0; }' },
      { path: 'docs/README.md', content: '# 使用说明' }
    ]);
    expect(parsed.answer).toContain('src/main.cpp');
    expect(parsed.warnings.some((warning) => warning.includes('docs/README.md'))).toBe(true);
    expect(parsed.warnings.some((warning) => warning.includes('empty.txt'))).toBe(true);
    expect(parsed.warnings.some((warning) => warning.includes('../escape.txt'))).toBe(true);
    expect(parsed.warnings.some((warning) => warning.includes('C:/absolute.txt'))).toBe(true);
  });

  it('requires at least one valid generated file', () => {
    expect(() => parseAnswerText(upload, '{"answer":"见附件","files":[]}')).toThrow('模型没有返回可提交的文件');
    expect(() => parseAnswerText(upload, '{"files":[{"path":"../bad.txt","content":"x"}]}')).toThrow(
      '模型没有返回可提交的文件'
    );
  });

  it('instructs the model to return a files array in the file-upload prompt', () => {
    const messages = buildQuestionMessages(upload, []);
    expect(messages[0].content).toContain('"files"');
    const content = messages[1].content;
    const text = typeof content === 'string' ? content : (content[0] as { text: string }).text;
    expect(text).toContain('这是一道文件上传题');
    expect(text).toContain('files');
    expect(text).toContain('提交源代码与说明文档');
  });
});

describe('buildQuestionMessages', () => {
  it('provides options, template and image placeholders', () => {
    const q = makeQuestion({
      type: 'code-fill',
      title: '补全程序',
      codeTemplate: '#include <iostream>\nint main() { /* TODO */ }',
      blankCount: 1,
      contentText: '补全下面的程序。',
      images: [
        {
          url: 'https://cg.hnu.edu.cn/img/example.png',
          localPath: 'C:/nonexistent/example.png',
          alt: '示例图'
        }
      ]
    });
    const messages = buildQuestionMessages(q, [{ dataUrl: 'data:image/png;base64,AAAA', name: '示例图' }]);
    expect(messages[0].role).toBe('system');
    expect(messages[0].content).toContain('只输出一个 JSON 对象');
    const parts = messages[1].content;
    expect(Array.isArray(parts)).toBe(true);
    if (Array.isArray(parts)) {
      expect(parts[0]).toMatchObject({ type: 'text' });
      const text = (parts[0] as { text: string }).text;
      expect(text).toContain('A. 选项甲');
      expect(text).toContain('补全下面的程序');
      expect(text).toContain('int main()');
      expect(text).toContain('本题附带 1 张题目图片');
      expect(parts[1]).toEqual({ type: 'text', text: '图片：示例图' });
      expect(parts.some((part) => part.type === 'image_url')).toBe(true);
    }
  });
});

describe('program-fill gap mode', () => {
  const template = [
    '#include <iostream>',
    'int main() {',
    '  int a = /*__GAP2__*/;',
    '  int b = /*__GAP1__*/;',
    '  // keep this comment and formatting',
    '  return /*__GAP3__*/;',
    '}'
  ].join('\n');
  const question = makeQuestion({
    type: 'code-fill',
    title: '补全程序',
    codeTemplate: template,
    blankCount: 3,
    options: [],
    contentText: '补全下面的程序，使输出正确。'
  });

  it('finds gap numbers in ascending order and only enables gap mode for code-fill templates', () => {
    expect(gapNumbersFromTemplate(template)).toEqual([1, 2, 3]);
    expect(gapNumbersFromTemplate(`${template} /*__GAP1__*/`)).toEqual([1, 2, 3]);
    expect(hasGapTemplate(question)).toBe(true);
    expect(hasGapTemplate(makeQuestion({ type: 'code-fill', codeTemplate: 'int main() { return 0; }' }))).toBe(false);
    expect(hasGapTemplate(makeQuestion({ type: 'programming', codeTemplate: template }))).toBe(false);
  });

  it('fills gaps by number and leaves every other template character untouched', () => {
    const filled = fillCodeTemplate(template, ['1 + 2', '10', '0']);
    expect(filled).toBe(template.replace('/*__GAP2__*/', '10').replace('/*__GAP1__*/', '1 + 2').replace('/*__GAP3__*/', '0'));
    expect(filled).toContain('  // keep this comment and formatting\n');
    expect(filled).not.toContain('__GAP');
  });

  it('assembles code from numbered gap answers regardless of their array order', () => {
    const raw = JSON.stringify({
      answers: [
        { gap: 3, code: '```cpp\n0\n```' },
        { gap: 1, answer: '1 + 2' },
        { gap: 2, value: '10' }
      ],
      code: '// model tried to rewrite the whole program and must be ignored',
      explanation: '按空位填回模板'
    });
    const parsed = parseAnswerText(question, raw);
    expect(parsed.answers).toEqual(['1 + 2', '10', '0']);
    expect(parsed.code).toBe(fillCodeTemplate(template, ['1 + 2', '10', '0']));
    expect(parsed.answer).toBe('');
    expect(parsed.explanation).toBe('按空位填回模板');
  });

  it('accepts sequential answers and an object keyed by gap number', () => {
    const sequential = parseAnswerText(question, JSON.stringify({ answers: ['1 + 2', '10', '0'] }));
    expect(sequential.code).toBe(fillCodeTemplate(template, ['1 + 2', '10', '0']));
    const keyed = parseAnswerText(question, JSON.stringify({ answers: { '1': '1 + 2', '2': '10', '3': '0' } }));
    expect(keyed.code).toBe(sequential.code);
  });

  it('rejects missing or empty gap answers instead of producing partial code', () => {
    expect(() => parseAnswerText(question, JSON.stringify({ answers: ['1 + 2', '10'] }))).toThrow(AnswerParseError);
    expect(() => parseAnswerText(question, JSON.stringify({ answers: ['1 + 2', '10'] }))).toThrow(/3 个空/);
    expect(() => parseAnswerText(question, JSON.stringify({ answers: [{ gap: 1, code: '1 + 2' }, { gap: 3, code: '0' }] }))).toThrow(/GAP2/);
    expect(() => parseAnswerText(question, JSON.stringify({ code: 'int main() { return 0; }' }))).toThrow(/answers/);
  });

  it('tells the model to preserve the template verbatim and answer gap by gap', () => {
    const messages = buildQuestionMessages(question, []);
    const parts = messages[1].content;
    const text = Array.isArray(parts) ? parts.map((part) => ('text' in part ? part.text : '')).join('\n') : String(parts);
    expect(text).toContain('/*__GAP1__*/');
    expect(text).toContain('/*__GAP2__*/');
    expect(text).toContain('/*__GAP3__*/');
    expect(text).toContain('禁止改写、删减、合并或重写模板中空位以外的任何代码');
    expect(text).toContain('共 3 个空');
    expect(text).toContain('code 留空');
    expect(messages[0].content).toContain('/*__GAPn__*/');
  });
});
