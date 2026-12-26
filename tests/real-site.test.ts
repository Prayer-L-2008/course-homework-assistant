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

describe('CourseGrading (希冀) live multiple-choice and single-choice pages', () => {
  const multiUrl = `${ORIGIN}/assignment/optionList.jsp?proNum=1&assignID=1644`;
  const multiHtml = `<!doctype html><html><head><title>课程作业平台</title></head><body>
    <div id="cgcontainerID">
      <ol class="breadcrumb">
        <li class="breadcrumb-item"><a href="/courselist.jsp?courseID=115">程序设计2026</a></li>
        <li class="breadcrumb-item"><a href="/assignment/index.jsp?courseID=115&amp;assignID=1644">练习九 类与对象</a></li>
        <li class="breadcrumb-item"><a href="/assignment/optionList.jsp?assignID=1644">多选题</a></li>
        <li class="breadcrumb-item active">1. 类与对象的基础概念</li>
      </ol>
      <div class="mt-3"><div class="card"><div class="card-body">
        <form name="answerForm23012" action="stuAnswerHandler.jsp" method="post">
          <input type="hidden" name="problemID" value="23012">
          <input type="hidden" name="assignID" value="1644">
          <input type="hidden" name="wtime" value="0">
          <div class="mb-3">1. 下列关于类与对象基础概念的说法，正确的有（ ）。</div>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" name="answer1" value="A" id="cgOption0_23012A">
            <span class="form-check-label" for="cgOption0_23012A">A. &nbsp;类是对象的抽象</span>
          </div>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" name="answer1" value="B" id="cgOption0_23012B">
            <span class="form-check-label" for="cgOption0_23012B">B. &nbsp;对象是类的实例</span>
          </div>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" name="answer1" value="C" id="cgOption0_23012C">
            <span class="form-check-label" for="cgOption0_23012C">C. &nbsp;一个类只能创建一个对象</span>
          </div>
          <div class="form-check">
            <input class="form-check-input" type="checkbox" name="answer1" value="D" id="cgOption0_23012D">
            <span class="form-check-label" for="cgOption0_23012D">D. &nbsp;类可以包含数据成员和成员函数</span>
          </div>
          <span id="saveTip23012">已提交</span>
          <a href="javascript:void(0)" onclick="submitAnswer()">提交并继续下一道题</a>
          <a href="/assignment/optionList.jsp?proNum=2&amp;assignID=1644">下一题</a>
        </form>
        <a href="/assignment/optionList.jsp?proNum=2&amp;assignID=1644">2. 类的访问权限与作用域</a>
        <a href="/assignment/optionList.jsp?proNum=3&amp;assignID=1644">3. 类的实现</a>
      </div></div></div>
    </div>
  </body></html>`;

  it('classifies optionList.jsp and singleOptionList.jsp pages as questions instead of assignment lists', () => {
    const classification = extractPageClassification(multiHtml, multiUrl);
    expect(classification.kind).toBe('question');
    expect(classification.questionItems).toBeUndefined();
    expect(extractPageClassification(multiHtml, `${ORIGIN}/assignment/singleOptionList.jsp?proNum=1&assignID=1644`).kind).toBe('question');
  });

  it('extracts a checkbox multiple-choice question with span labels, clean stem, and all options', () => {
    const detail = extractQuestionDetail(multiHtml, multiUrl, '1. 类与对象的基础概念', '多选题');
    expect(detail.type).toBe('multiple-choice');
    expect(detail.delivery).toBe('txt');
    expect(detail.title).toBe('类与对象的基础概念');
    expect(detail.options).toEqual([
      { key: 'A', text: '类是对象的抽象' },
      { key: 'B', text: '对象是类的实例' },
      { key: 'C', text: '一个类只能创建一个对象' },
      { key: 'D', text: '类可以包含数据成员和成员函数' }
    ]);
    expect(detail.contentText).toContain('下列关于类与对象基础概念的说法，正确的有');
    expect(detail.contentText).not.toContain('A. 类是对象的抽象');
    expect(detail.contentText).not.toContain('提交并继续下一道题');
    expect(detail.contentText).not.toContain('已提交');
    expect(detail.warnings.some((warning) => warning.includes('选项'))).toBe(false);
  });

  it('collects single-choice and multiple-choice links from an assignment page with canonical categories', () => {
    const html = `<!doctype html><html><body><table>
      <tr><td>1.</td><td><a href="/assignment/singleOptionList.jsp?proNum=1&amp;assignID=1644">类的封装</a></td><td>2.00</td><td>已提交</td></tr>
      <tr><td>2.</td><td><a href="/assignment/optionList.jsp?proNum=1&amp;assignID=1644">类与对象的基础概念</a></td><td>2.00</td><td>已提交</td></tr>
      <tr><td>3.</td><td><a href="/assignment/programFillGapList.jsp?proNum=1&amp;assignID=1644">实现分数形式的有理数存储</a></td><td>10.00</td><td>未提交</td></tr>
    </table></body></html>`;
    const items = extractXijiProblemLinks(parseHtml(html), `${ORIGIN}/assignment/index.jsp?courseID=115&assignID=1644`);
    expect(items.map((item) => [item.category, item.number, item.title, item.questionUrl])).toEqual([
      ['单选题', '1', '类的封装', `${ORIGIN}/assignment/singleOptionList.jsp?proNum=1&assignID=1644`],
      ['多选题', '1', '类与对象的基础概念', `${ORIGIN}/assignment/optionList.jsp?proNum=1&assignID=1644`],
      ['程序填空题', '1', '实现分数形式的有理数存储', `${ORIGIN}/assignment/programFillGapList.jsp?proNum=1&assignID=1644`]
    ]);
    const list = extractAssignmentList(html, `${ORIGIN}/assignment/index.jsp?courseID=115&assignID=1644`);
    expect(list.items.map((item) => item.title)).toEqual(['类的封装', '类与对象的基础概念', '实现分数形式的有理数存储']);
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

  it('reconstructs the real cgsoucecode template with gap wrappers and never leaks student answers or editor widgets', () => {
    const html = `<!doctype html><html><body>
      <div id="cgcontainerID">
        <div id="cgcode_description-content"><div>1. 实现分数形式的有理数存储</div><p>补全有理数类的构造函数与加法运算符。</p></div>
        <form id="uploadFORM" name="uploadFORM" action="showProcessMsg.jsp" method="post">
          <input type="hidden" name="problemID" value="23011">
          <input type="hidden" name="assignID" value="1644">
          <div id="cgsoucecode" style="width:100%;height:100%">
            <div style="background-color:#f9f9f9">
              <code class="cgcode c++ hljs language-cpp">#include &lt;iostream&gt;
using namespace std;
class Rational {
private:
    int num, den;
public:
    Rational(int n = 0, int d = 1) {
        num = </code>
              <input type="hidden" name="answer1" id="answer1">
              <span class="cg_gapwrap" data-hllang="c++"><pre class="cg_gap_hl" aria-hidden="true">n; den = d; }</pre><textarea name="answerInput1" rows="6" cols="60">// STUDENT_ATTEMPT_DO_NOT_LEAK_1</textarea></span>
              <code class="cgcode c++ hljs language-cpp">
        if (den &lt; 0) { num = -num; den = -den; }
    }
    friend Rational operator+(const Rational&amp; a, const Rational&amp; b) {
        return Rational(</code>
              <input type="hidden" name="answer2" id="answer2">
              <span class="cg_gapwrap"><pre class="cg_gap_hl">a.num * b.den + b.num * a.den, a.den * b.den</pre><textarea name="answerInput2" rows="6" cols="60">// STUDENT_ATTEMPT_DO_NOT_LEAK_2</textarea></span>
              <code class="cgcode c++ hljs language-cpp">);
    }
};
int main() {
    Rational a(1, 2), b(1, 3);
    Rational c = a + b;
    return 0;
}</code>
            </div>
          </div>
          <select id="language"><option selected>C++</option></select>
          <div id="get-width" class="CodeMirror"><div class="CodeMirror-code">编辑器里的高亮复制内容不应进入模板</div></div>
          <button id="cgSubmitBtn" type="submit">提交</button>
        </form>
      </div>
    </body></html>`;
    const url = `${ORIGIN}/assignment/programFillGapList.jsp?proNum=1&assignID=1644`;
    const detail = extractQuestionDetail(html, url, '', '程序填空题');
    expect(detail.type).toBe('code-fill');
    expect(detail.delivery).toBe('cpp');
    expect(detail.title).toBe('实现分数形式的有理数存储');
    expect(detail.blankCount).toBe(2);
    expect(detail.requiredLanguage).toBe('cpp');
    expect(detail.codeTemplate).toContain('Rational(int n = 0, int d = 1) {');
    expect(detail.codeTemplate).toContain('num = /*__GAP1__*/');
    expect(detail.codeTemplate).toContain('return Rational(/*__GAP2__*/');
    expect(detail.codeTemplate).toContain('if (den < 0) { num = -num; den = -den; }');
    expect(detail.codeTemplate).toContain('int main() {');
    expect(detail.codeTemplate).not.toContain('STUDENT_ATTEMPT_DO_NOT_LEAK');
    expect(detail.codeTemplate).not.toContain('answerInput');
    expect(detail.codeTemplate).not.toContain('cg_gapwrap');
    expect(detail.codeTemplate).not.toContain('编辑器里的高亮复制内容');
    expect(detail.codeTemplate).not.toContain('<textarea');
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
