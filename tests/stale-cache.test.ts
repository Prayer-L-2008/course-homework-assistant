import { describe, expect, it } from 'vitest';
import { hasStaleQuestionCache } from '../src/shared/types';
import type { Question } from '../src/shared/types';

function question(patch: Partial<Question>): Question {
  return {
    id: 'q1',
    title: '题目',
    type: 'single-choice',
    delivery: 'txt',
    contentText: '',
    options: [],
    blankCount: 0,
    codeTemplate: '',
    attachments: [],
    images: [],
    sourceUrl: 'https://cg.hnu.edu.cn/assignment/optionList.jsp?proNum=1&assignID=1644',
    warnings: [],
    contentHash: 'h',
    ...patch
  };
}

describe('hasStaleQuestionCache', () => {
  it('flags old multiple-choice stubs saved from optionList.jsp without options', () => {
    expect(hasStaleQuestionCache([question({ type: 'multiple-choice' })])).toBe(true);
  });

  it('flags old single-choice stubs saved from singleOptionList.jsp without options', () => {
    expect(
      hasStaleQuestionCache([
        question({
          sourceUrl: 'https://cg.hnu.edu.cn/assignment/singleOptionList.jsp?proNum=1&assignID=1644'
        })
      ])
    ).toBe(true);
  });

  it('does not flag choice questions that already contain parsed options', () => {
    expect(
      hasStaleQuestionCache([
        question({
          type: 'multiple-choice',
          options: [
            { key: 'A', text: '栈' },
            { key: 'B', text: '队列' }
          ]
        })
      ])
    ).toBe(false);
  });

  it('flags old program-fill stubs whose template has no gap markers', () => {
    expect(
      hasStaleQuestionCache([
        question({
          type: 'code-fill',
          delivery: 'cpp',
          codeTemplate: 'class Rational { /* old fragment */ };',
          sourceUrl: 'https://cg.hnu.edu.cn/assignment/programFillGapList.jsp?proNum=1&assignID=1644'
        })
      ])
    ).toBe(true);
  });

  it('accepts program-fill templates that already contain gap markers', () => {
    expect(
      hasStaleQuestionCache([
        question({
          type: 'code-fill',
          delivery: 'cpp',
          codeTemplate: 'int main() {\n  /*__GAP1__*/\n}',
          sourceUrl: 'https://cg.hnu.edu.cn/assignment/programFillGapList.jsp?proNum=1&assignID=1644'
        })
      ])
    ).toBe(false);
  });

  it('ignores empty-question assignments and unrelated pages', () => {
    expect(hasStaleQuestionCache([])).toBe(false);
    expect(
      hasStaleQuestionCache([
        question({
          type: 'programming',
          delivery: 'cpp',
          sourceUrl: 'https://cg.hnu.edu.cn/assignment/programList.jsp?proNum=1&assignID=1644'
        })
      ])
    ).toBe(false);
  });
});
