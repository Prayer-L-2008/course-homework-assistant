import { describe, expect, it } from 'vitest';
import {
  extractAssignmentList,
  extractInlineQuizQuestion,
  extractNavigationLinks,
  extractPageClassification,
  extractQuestionDetail,
  extractXijiProblemLinks,
  parseAssignmentList
} from '../src/main/site/extract';
import { parseHtml } from '../src/main/site/html';
import { scrapeAll, type PageLoader, type ScrapePage } from '../src/main/site/scraper';

const ORIGIN = 'https://cg.hnu.edu.cn';

const assignmentHtml = `<!doctype html><html><head><title>课程作业平台</title></head><body>
  <ol class="breadcrumb">
    <li class="breadcrumb-item"><a href="/">首页</a></li>
    <li class="breadcrumb-item active">第三章作业</li>
  </ol>
  <h2>第三章作业</h2>
  <table>
    <tr><td>1</td><td><a href="/assignment/programList.jsp?proNum=1&amp;assignID=53">1. 求最大公约数</a></td><td>编程题</td></tr>
    <tr><td>2</td><td><a href="/assignment/programFillGapList.jsp?proNum=1&amp;assignID=53">程序填空题 1</a></td><td>程序填空题</td></tr>
  </table>
  <div class="problem-list">
    <a href="/assignment/programList_ce.jsp?proNum=2&amp;assignID=53">2. 区间求和</a>
    <a href="/assignment/programWithInterfaceList.jsp?proNum=3&amp;assignID=53">3. 实现接口</a>
    <a href="/assignment/programList.jsp?proNum=9&amp;assignID=999">9. 其他作业</a>
  </div>
  <script>
    var link = "/assignment/programWithInterfaceList.jsp?proNum=4&assignID=53&courseID=7";
  </script>
</body></html>`;

describe('CourseGrading (希冀) assignment page adapter', () => {
  it('collects all four programming page types, including links that only exist in inline scripts', () => {
    const doc = parseHtml(assignmentHtml);
    const items = extractXijiProblemLinks(doc, `${ORIGIN}/assignment/index.jsp?assignID=53`);
    expect(items.map((item) => [item.category, item.number, item.title])).toEqual([
      ['编程题', '1', '求最大公约数'],
      ['编程题', '2', '区间求和'],
      ['程序填空题', '1', '程序填空题 1'],
      ['编程题（接口实现）', '3', '实现接口'],
      ['编程题（接口实现）', '4', '接口实现题 4']
    ]);
    expect(items.map((item) => item.questionUrl)).toEqual([
      `${ORIGIN}/assignment/programList.jsp?proNum=1&assignID=53`,
      `${ORIGIN}/assignment/programList_ce.jsp?proNum=2&assignID=53`,
      `${ORIGIN}/assignment/programFillGapList.jsp?proNum=1&assignID=53`,
      `${ORIGIN}/assignment/programWithInterfaceList.jsp?proNum=3&assignID=53`,
      `${ORIGIN}/assignment/programWithInterfaceList.jsp?proNum=4&assignID=53`
    ]);
  });

  it('classifies a real assignment page with only problem links as an assignment list', () => {
    const url = `${ORIGIN}/assignment/index.jsp?assignID=53`;
    const classification = extractPageClassification(assignmentHtml, url);
    expect(classification.kind).toBe('assignment-list');
    expect(classification.questionItems).toHaveLength(5);
    const list = extractAssignmentList(assignmentHtml, url);
    expect(list.title).toBe('第三章作业');
    expect(list.warnings).toEqual([]);
  });

  it('keeps assignment entries whose link text is an action word and never treats them as questions', () => {
    const activeHtml = `<!doctype html><html><body>
      <h1>进行中的作业</h1>
      <table>
        <tr><td><a href="/assignment/index.jsp?assignID=53">查看</a></td><td>第三章作业</td></tr>
        <tr><td><a href="/assignment/index.jsp?assignID=54">进入</a></td><td>第四章作业</td></tr>
      </table>
    </body></html>`;
    const pageUrl = `${ORIGIN}/assignment/mainActiveAssigns.jsp`;
    const doc = parseHtml(activeHtml);
    const links = extractNavigationLinks(doc, pageUrl);
    expect(links.map((link) => link.url)).toEqual([
      `${ORIGIN}/assignment/index.jsp?assignID=53`,
      `${ORIGIN}/assignment/index.jsp?assignID=54`
    ]);
    expect(extractXijiProblemLinks(doc, pageUrl)).toEqual([]);
    expect(extractAssignmentList(activeHtml, pageUrl).items).toEqual([]);
    expect(extractPageClassification(activeHtml, pageUrl).kind).toBe('index');
  });
});

describe('CourseGrading (希冀) inline objective questions', () => {
  const quizHtml = `<!doctype html><html><head><title>客观题练习</title></head><body>
    <form name="answerForm3001" action="/assignment/stuAnswerHandler.jsp" method="post">
      <input type="hidden" name="problemID" value="3001">
      <div>1. 下列哪种数据结构是先进先出的？<br>A. 栈<br>B. 队列<br>C. 树<br>D. 图</div>
      <label><input type="radio" name="answer1" value="A">A</label>
      <label><input type="radio" name="answer1" value="B">B</label>
    </form>
    <form name="answerForm3002" action="/assignment/stuAnswerHandler.jsp" method="post">
      <input type="hidden" name="problemID" value="3002">
      <div>2. 栈是一种后进先出的数据结构。<br><br>正确<br>错误</div>
      <label><input type="radio" name="answer" value="true">正确</label>
      <label><input type="radio" name="answer" value="false">错误</label>
    </form>
    <form name="answerForm3003" action="/assignment/stuAnswerHandler.jsp" method="post">
      <input type="hidden" name="problemID" value="3003">
      <div>3. 多选题：下列属于线性结构的有（ ）。<br>A. 数组<br>B. 链表<br>C. 二叉树<br>D. 栈</div>
      <label><input type="checkbox" name="answer1" value="A">A</label>
      <label><input type="checkbox" name="answer1" value="B">B</label>
    </form>
    <form name="answerForm3004" action="/assignment/stuAnswerHandler.jsp" method="post">
      <input type="hidden" name="problemID" value="3004">
      <div>4. 在 C++ 中，int 通常占 ___ 个字节，char 占 ___ 个字节。</div>
      <input type="text" name="answer1">
      <input type="text" name="answer2">
    </form>
  </body></html>`;

  it('splits each answerForm into a separate question during list parsing', () => {
    const url = `${ORIGIN}/assignment/index.jsp?assignID=60`;
    const doc = parseHtml(quizHtml);
    const list = parseAssignmentList(doc, url);
    expect(list.items.map((item) => [item.category, item.inlineQuiz?.index, item.inlineQuiz?.pid])).toEqual([
      ['单选题', 0, '3001'],
      ['判断题', 1, '3002'],
      ['多选题', 2, '3003'],
      ['填空题', 3, '3004']
    ]);
    expect(list.items[0]?.title).toContain('下列哪种数据结构');
    expect(list.items[1]?.questionUrl).toBe(`${url}#cg-quiz-3002`);
    expect(extractPageClassification(quizHtml, url).kind).toBe('assignment-list');
  });

  it('extracts answerable details for each type and delivers objective questions as txt', () => {
    const url = `${ORIGIN}/assignment/index.jsp?assignID=60`;
    const doc = parseHtml(quizHtml);

    const single = extractInlineQuizQuestion(doc, url, 0, '3001');
    expect(single?.type).toBe('single-choice');
    expect(single?.delivery).toBe('txt');
    expect(single?.options).toEqual([
      { key: 'A', text: '栈' },
      { key: 'B', text: '队列' },
      { key: 'C', text: '树' },
      { key: 'D', text: '图' }
    ]);
    expect(single?.contentText).toContain('下列哪种数据结构是先进先出的');

    const judge = extractInlineQuizQuestion(doc, url, 1, '3002');
    expect(judge?.type).toBe('true-false');
    expect(judge?.delivery).toBe('txt');
    expect(judge?.options).toEqual([]);
    expect(judge?.contentText).toContain('栈是一种后进先出的数据结构');

    const multiple = extractInlineQuizQuestion(doc, url, 2, '3003');
    expect(multiple?.type).toBe('multiple-choice');
    expect(multiple?.delivery).toBe('txt');
    expect(multiple?.options.map((option) => option.key)).toEqual(['A', 'B', 'C', 'D']);

    const blank = extractInlineQuizQuestion(doc, url, 3, '3004');
    expect(blank?.type).toBe('fill-blank');
    expect(blank?.delivery).toBe('txt');
    expect(blank?.blankCount).toBe(2);
    expect(blank?.contentText).toContain('在 C++ 中');
  });
});

describe('CourseGrading (希冀) detail pages', () => {
  it('uses the col-10 statement between breadcrumb and hr, skipping page footer chrome', () => {
    const html = `<!doctype html><html><head><title>编程题 - 课程作业平台</title></head><body>
      <div id="cgcontainerID"><div class="row">
        <div class="col-10">
          <nav aria-label="breadcrumb"><ol class="breadcrumb">
            <li class="breadcrumb-item">作业</li>
            <li class="breadcrumb-item active">编程题</li>
          </ol></nav>
          <div class="statement">
            <div>1. 求最大公约数</div>
            <p>输入两个正整数 a 和 b，使用 C++ 编写程序输出它们的最大公约数。</p>
            <p>输入格式：一行两个整数。</p>
          </div>
          <hr>
          <div class="footer">Copyright 湖南大学 无关页脚内容</div>
        </div>
        <div class="col-2">侧边栏无关内容</div>
      </div></div>
    </body></html>`;
    const detail = extractQuestionDetail(html, `${ORIGIN}/assignment/programList.jsp?proNum=1&assignID=53`, '备用标题', '编程题');
    expect(detail.title).toBe('求最大公约数');
    expect(detail.number).toBe('1');
    expect(detail.type).toBe('programming');
    expect(detail.delivery).toBe('cpp');
    expect(detail.requiredLanguage).toBe('cpp');
    expect(detail.contentText).toContain('输入两个正整数');
    expect(detail.contentText).toContain('输入格式');
    expect(detail.contentText).not.toContain('Copyright');
    expect(detail.contentText).not.toContain('侧边栏无关内容');
  });

  it('uses the description-content container and CodeMirror code template for _ce pages', () => {
    const html = `<!doctype html><html><body>
      <div id="cgcode_description-content">
        <div>3. 区间求和</div>
        <p>给定 n 个整数，输出区间 [l, r] 的和，使用 C++ 实现。</p>
      </div>
      <div class="CodeMirror">
        <div class="CodeMirror-line">#include &lt;iostream&gt;</div>
        <div class="CodeMirror-line">int main() { return 0; }</div>
      </div>
    </body></html>`;
    const detail = extractQuestionDetail(html, `${ORIGIN}/assignment/programList_ce.jsp?proNum=2&assignID=53`, '', '编程题');
    expect(detail.title).toBe('区间求和');
    expect(detail.number).toBe('3');
    expect(detail.type).toBe('programming');
    expect(detail.delivery).toBe('cpp');
    expect(detail.codeTemplate).toContain('#include <iostream>');
    expect(detail.codeTemplate).toContain('int main()');
  });

  it('reconstructs a program-fill template from code.cgcode and answer textareas', () => {
    const html = `<!doctype html><html><body>
      <div id="cgcontainerID"><div class="row"><div class="col-10">
        <nav aria-label="breadcrumb"><ol class="breadcrumb">
          <li class="breadcrumb-item active">程序填空题</li>
        </ol></nav>
        <div id="cgcode_description-content"><div>1. 补全程序，输出 hello。</div><p>请补全 C++ 代码。</p></div>
        <form id="uploadFORM" name="uploadFORM">
          <code class="cgcode">#include &lt;iostream&gt;
int main() {
</code><textarea name="answer1"></textarea><code class="cgcode">  return 0;
}</code>
        </form>
        <hr><footer>页脚无关内容</footer>
      </div></div></div>
    </body></html>`;
    const detail = extractQuestionDetail(html, `${ORIGIN}/assignment/programFillGapList.jsp?proNum=1&assignID=53`, '', '程序填空题');
    expect(detail.type).toBe('code-fill');
    expect(detail.delivery).toBe('cpp');
    expect(detail.title).toBe('补全程序，输出 hello。');
    expect(detail.blankCount).toBe(1);
    expect(detail.codeTemplate).toContain('#include <iostream>');
    expect(detail.codeTemplate).toContain('/*__GAP1__*/');
    expect(detail.codeTemplate).toContain('return 0;');
    expect(detail.codeTemplate).not.toContain('页脚无关内容');
  });

  it('falls back to uploadFORM text and preserves real gap numbers when code.cgcode is absent', () => {
    const html = `<!doctype html><html><body>
      <div id="cgcontainerID"><div class="row"><div class="col-10">
        <nav aria-label="breadcrumb"><ol class="breadcrumb">
          <li class="breadcrumb-item active">程序填空题</li>
        </ol></nav>
        <div id="cgcode_description-content"><div>2. 补全并理解变量作用域。</div><p>填写两个空。</p></div>
        <form id="uploadFORM" name="uploadFORM">
          <input type="hidden" name="assignID" value="53">
          <pre class="code">#include &lt;iostream&gt;<br>int main() {<br>  int x = <textarea name="answer2"></textarea>;<br>  return 0;<br>}</pre>
          <textarea name="answer5"></textarea>
          <button type="submit">提交</button>
        </form>
        <hr>
      </div></div></div>
    </body></html>`;
    const detail = extractQuestionDetail(html, `${ORIGIN}/assignment/programFillGapList.jsp?proNum=2&assignID=53`, '', '程序填空题');
    expect(detail.type).toBe('code-fill');
    expect(detail.blankCount).toBe(2);
    expect(detail.codeTemplate).toContain('#include <iostream>');
    expect(detail.codeTemplate).toContain('int x = /*__GAP2__*/;');
    expect(detail.codeTemplate).toContain('/*__GAP5__*/');
    expect(detail.codeTemplate).not.toContain('提交');
    expect(detail.codeTemplate).not.toContain('assignID');
  });
});

describe('scrapeAll integration with real-site page structure', () => {
  it('walks active assignments, splits inline quiz questions, and loads programming pages once each', async () => {
    const indexHtml = `<!doctype html><html><body><h1>课程作业</h1>
      <a href="/assignment/mainActiveAssigns.jsp">进行中的作业</a>
    </body></html>`;
    const activeHtml = `<!doctype html><html><body><h1>进行中的作业</h1>
      <table><tr><td><a href="/assignment/index.jsp?assignID=53">查看</a></td><td>第三章作业</td></tr></table>
    </body></html>`;
    const assignmentPageHtml = `<!doctype html><html><body>
      <ol class="breadcrumb"><li class="breadcrumb-item active">第三章作业</li></ol>
      <table>
        <tr><td><a href="/assignment/programList.jsp?proNum=1&amp;assignID=53">1. 求最大公约数</a></td><td>编程题</td></tr>
        <tr><td><a href="/assignment/programFillGapList.jsp?proNum=1&amp;assignID=53">程序填空题 1</a></td><td>程序填空题</td></tr>
      </table>
      <form name="answerForm3001" action="/assignment/stuAnswerHandler.jsp" method="post">
        <input type="hidden" name="problemID" value="3001">
        <div>1. 下列哪种数据结构是先进先出的？<br>A. 栈<br>B. 队列<br>C. 树<br>D. 图</div>
        <input type="radio" name="answer1" value="A">
      </form>
    </body></html>`;
    const programHtml = `<!doctype html><html><body>
      <div id="cgcontainerID"><div class="row"><div class="col-10">
        <nav aria-label="breadcrumb"><ol class="breadcrumb"><li class="breadcrumb-item active">编程题</li></ol></nav>
        <div><div>1. 求最大公约数</div><p>输入两个正整数 a 和 b，使用 C++ 编写程序输出最大公约数。</p></div>
        <hr><footer>无关页脚</footer>
      </div></div></div>
    </body></html>`;
    const gapHtml = `<!doctype html><html><body>
      <div id="cgcontainerID"><div class="row"><div class="col-10">
        <nav aria-label="breadcrumb"><ol class="breadcrumb"><li class="breadcrumb-item active">程序填空题</li></ol></nav>
        <div id="cgcode_description-content"><div>1. 补全程序，输出 hello。</div><p>请补全 C++ 代码。</p></div>
        <form id="uploadFORM" name="uploadFORM">
          <code class="cgcode">#include &lt;iostream&gt;
int main() {
</code><textarea name="answer1"></textarea><code class="cgcode">  return 0;
}</code>
        </form>
        <hr><footer>无关页脚</footer>
      </div></div></div>
    </body></html>`;

    const pages: Record<string, string> = {
      '/assignment/index.jsp': indexHtml,
      '/assignment/mainActiveAssigns.jsp': activeHtml,
      '/assignment/index.jsp?assignID=53': assignmentPageHtml,
      '/assignment/programList.jsp?proNum=1&assignID=53': programHtml,
      '/assignment/programFillGapList.jsp?proNum=1&assignID=53': gapHtml
    };
    const requested: string[] = [];
    const loader: PageLoader = {
      async loadPage(url: string): Promise<ScrapePage> {
        requested.push(url);
        const parsed = new URL(url);
        const key = `${parsed.pathname}${parsed.search}`;
        const html = pages[key];
        if (!html) throw new Error(`Unexpected URL in test: ${key}`);
        return { finalUrl: url, title: '', html };
      }
    };

    const result = await scrapeAll(
      { loader, session: null, attachmentsDir: 'unused-in-test' },
      { politeDelayMs: 0, maxPages: 30 }
    );

    expect(result.assignments).toHaveLength(1);
    const assignment = result.assignments[0]!;
    expect(assignment.title).toBe('第三章作业');
    expect(assignment.questions).toHaveLength(3);
    const byDelivery = assignment.questions.map((question) => [question.type, question.delivery, question.title]);
    expect(byDelivery).toEqual([
      ['programming', 'cpp', '求最大公约数'],
      ['code-fill', 'cpp', '补全程序，输出 hello。'],
      ['single-choice', 'txt', '下列哪种数据结构是先进先出的？']
    ]);
    expect(assignment.questions[2]?.options.map((option) => option.key)).toEqual(['A', 'B', 'C', 'D']);
    expect(assignment.questions[1]?.codeTemplate).toContain('/*__GAP1__*/');
    // The assignment page is requested once, and inline quiz items do not trigger extra page loads.
    expect(requested.filter((url) => url.endsWith('assignID=53') && url.includes('index.jsp'))).toHaveLength(1);
  });
});
