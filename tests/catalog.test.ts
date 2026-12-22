import { describe, expect, it } from 'vitest';
import {
  isUsableAssignmentTitle,
  materializeAssignments,
  parseCourseAssignmentSeeds,
  parseCourseSeeds
} from '../src/main/site/catalog';
import { coursePageUrl } from '../src/main/site/constants';
import { parseHtml } from '../src/main/site/html';

describe('parseCourseSeeds', () => {
  it('reads course names from table cells and ignores the "all courses" link', () => {
    const doc = parseHtml(`
      <table>
        <tr><td>课程列表</td><td><a href="/courselist.jsp?courseID=0">全部课程</a></td></tr>
        <tr><td>数据结构</td><td><a href="/courselist.jsp?courseID=12">进入</a></td></tr>
        <tr><td><a href="courselist.jsp?courseID=34">操作系统</a></td><td>专业必修</td></tr>
        <tr><td>外站</td><td><a href="https://example.com/courselist.jsp?courseID=99">进入</a></td></tr>
      </table>`);
    const seeds = parseCourseSeeds(doc, 'https://cg.hnu.edu.cn/courselist.jsp?courseID=0');
    expect(seeds.map((seed) => [seed.remoteId, seed.name, seed.url])).toEqual([
      ['12', '数据结构', coursePageUrl('12')],
      ['34', '操作系统', coursePageUrl('34')]
    ]);
  });

  it('falls back to a readable placeholder when a course link has only an action label', () => {
    const doc = parseHtml('<div class="row"><a href="/courselist.jsp?courseID=56">进入课程</a></div>');
    const seeds = parseCourseSeeds(doc, 'https://cg.hnu.edu.cn/courselist.jsp?courseID=0');
    expect(seeds).toHaveLength(1);
    expect(seeds[0].name).toBe('课程 56');
    expect(seeds[0].url).toBe(coursePageUrl('56'));
  });
});

describe('parseCourseAssignmentSeeds', () => {
  it('keeps the real assignment name from a sibling cell and filters question links', () => {
    const doc = parseHtml(`
      <table>
        <tr>
          <td>第一章 绪论作业</td>
          <td>进行中</td>
          <td><a href="/assignment/index.jsp?assignID=1001">查看</a></td>
        </tr>
        <tr>
          <td><a href="/assignment/index.jsp?assignID=1002">第二章 线性表作业</a></td>
          <td>未提交</td>
          <td><a href="/assignment/programList.jsp?proNum=1&assignID=1002">编程题</a></td>
        </tr>
        <tr>
          <td><a href="/assignment/problemContent.jsp?assignID=1002&problemId=3">题目</a></td>
        </tr>
      </table>`);
    const seeds = parseCourseAssignmentSeeds(doc, 'https://cg.hnu.edu.cn/assignment/index.jsp');
    expect(seeds.map((seed) => [seed.remoteId, seed.title])).toEqual([
      ['1001', '第一章 绪论作业'],
      ['1002', '第二章 线性表作业']
    ]);
    expect(seeds[1].url).toContain('assignID=1002');
  });

  it('replaces a placeholder title when the same assignment appears again with a real name', () => {
    const doc = parseHtml(`
      <a href="/assignment/index.jsp?assignID=2001">查看</a>
      <a href="/assignment/index.jsp?assignID=2001">第三章 栈与队列</a>`);
    const seeds = parseCourseAssignmentSeeds(doc, 'https://cg.hnu.edu.cn/assignment/index.jsp');
    expect(seeds).toHaveLength(1);
    expect(seeds[0].title).toBe('第三章 栈与队列');
  });

  it('never uses generic action, status or URL text as the assignment name', () => {
    for (const label of ['查看', '作业详情', '已截止', '未提交', 'https://cg.hnu.edu.cn/assignment/index.jsp']) {
      expect(isUsableAssignmentTitle(label)).toBe(false);
    }
    expect(isUsableAssignmentTitle('第一章 绪论作业')).toBe(true);
  });
});

describe('materializeAssignments', () => {
  it('updates names and keeps already-loaded questions when assignments are refreshed', () => {
    const seeds = [
      { remoteId: '1001', title: '第一章 绪论作业', url: 'https://cg.hnu.edu.cn/assignment/index.jsp?assignID=1001', statusText: '进行中', warnings: [] },
      { remoteId: '1002', title: '第二章 线性表作业', url: 'https://cg.hnu.edu.cn/assignment/index.jsp?assignID=1002', warnings: [] }
    ];
    const existing = [
      {
        id: 'a1001',
        remoteId: '1001',
        courseId: 'old-course',
        courseName: '旧课程名',
        title: '旧名字',
        url: 'https://cg.hnu.edu.cn/assignment/index.jsp?assignID=1001',
        questionCount: 1,
        questions: [
          {
            id: 'q1',
            title: '已加载的题目',
            type: 'programming' as const,
            delivery: 'cpp' as const,
            contentText: '题干',
            options: [],
            blankCount: 0,
            codeTemplate: '',
            attachments: [],
            images: [],
            sourceUrl: 'https://cg.hnu.edu.cn/assignment/programList.jsp?proNum=1&assignID=1001',
            warnings: [],
            contentHash: 'h1'
          }
        ],
        syncedAt: '2026-01-01T00:00:00.000Z',
        contentHash: 'old-hash',
        warnings: [],
        questionsLoaded: true
      }
    ];
    const next = materializeAssignments({ id: 'new-course', name: '数据结构' }, seeds, existing);
    expect(next).toHaveLength(2);
    expect(next[0].title).toBe('第一章 绪论作业');
    expect(next[0].courseName).toBe('数据结构');
    expect(next[0].questionsLoaded).toBe(true);
    expect(next[0].questions[0].title).toBe('已加载的题目');
    expect(next[1].questionsLoaded).toBe(false);
    expect(next[1].questions).toEqual([]);
    expect(next[1].questionCount).toBe(0);
  });
});
