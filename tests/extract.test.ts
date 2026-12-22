import { describe, expect, it } from 'vitest';
import {
  extractAssignmentList,
  extractPageClassification,
  extractQuestionDetail,
  findNextPageUrl,
  inferQuestionType,
  isLoginPage,
  isSameSiteUrl
} from '../src/main/site/extract';
import { parseHtml } from '../src/main/site/html';

describe('extractQuestionDetail', () => {
  it('extracts a multiple-choice question with radio options', () => {
    const html = `
      <html><body>
        <div class="problem-title">多选题：下列说法正确的是</div>
        <div class="problem-content">
          <p>下列关于数据结构的说法，正确的有（ ）。</p>
          <div><input type="radio" name="option" id="o1" value="A"><label for="o1">A. 栈是先进先出的</label></div>
          <div><input type="checkbox" name="option" id="o2" value="B"><label for="o2">B. 队列是先进先出的</label></div>
          <div><input type="checkbox" name="option" id="o3" value="C"><label for="o3">C. 二叉树每个结点最多有两个孩子</label></div>
        </div>
      </body></html>`;
    const detail = extractQuestionDetail(html, 'https://cg.hnu.edu.cn/assignment/problem?id=101', '备用标题', '多选题');
    expect(detail.type).toBe('multiple-choice');
    expect(detail.delivery).toBe('txt');
    expect(detail.title).toBe('多选题：下列说法正确的是');
    expect(detail.options).toEqual([
      { key: 'A', text: '栈是先进先出的' },
      { key: 'B', text: '队列是先进先出的' },
      { key: 'C', text: '二叉树每个结点最多有两个孩子' }
    ]);
    expect(detail.contentText).toContain('下列关于数据结构的说法');
    expect(detail.sourceUrl).toBe('https://cg.hnu.edu.cn/assignment/problem?id=101');
  });

  it('counts fill blanks and prefers txt delivery', () => {
    const html = `
      <html><body>
        <div class="problem-title">填空题：基本概念</div>
        <div class="problem-content">
          <p>栈是一种 ___ 结构，队列是一种 ___ 结构。</p>
          <input type="text" name="answer1" />
          <input type="text" name="answer2" />
        </div>
      </body></html>`;
    const detail = extractQuestionDetail(html, 'https://cg.hnu.edu.cn/assignment/problem?id=102', '', '填空题');
    expect(detail.type).toBe('fill-blank');
    expect(detail.blankCount).toBe(2);
    expect(detail.delivery).toBe('txt');
    expect(detail.images).toEqual([]);
  });

  it('extracts a programming question with its code template', () => {
    const html = `
      <html><body>
        <div class="problem-title">编程题：两数之和</div>
        <div class="problem-content">
          <p>输入两个整数 a 和 b，输出它们的和。</p>
          <p>样例输入：1 2</p><p>样例输出：3</p>
          <textarea name="code" id="code">#include &lt;iostream&gt;
int main() { return 0; }</textarea>
        </div>
      </body></html>`;
    const detail = extractQuestionDetail(html, 'https://cg.hnu.edu.cn/assignment/problem?id=103', '', '编程题');
    expect(detail.type).toBe('programming');
    expect(detail.delivery).toBe('cpp');
    expect(detail.codeTemplate).toContain('#include <iostream>');
    expect(detail.codeTemplate).toContain('int main()');
  });

  it('extracts attachment links and images from the content', () => {
    const html = `
      <html><body>
        <div class="problem-title">简答题：阅读材料</div>
        <div class="problem-content">
          <p>请根据附件和图片回答问题。</p>
          <img src="/files/diagram.png" alt="示意图" />
          <a href="/files/material.pdf">附件：材料.pdf</a>
          <a href="/assignment/problem?id=999">题目链接</a>
        </div>
      </body></html>`;
    const detail = extractQuestionDetail(html, 'https://cg.hnu.edu.cn/assignment/problem?id=104', '', '简答题');
    expect(detail.type).toBe('short-answer');
    expect(detail.attachmentLinks).toHaveLength(1);
    expect(detail.attachmentLinks[0]).toMatchObject({
      url: 'https://cg.hnu.edu.cn/files/material.pdf',
      name: '材料.pdf'
    });
    expect(detail.images.some((image) => image.url === 'https://cg.hnu.edu.cn/files/diagram.png')).toBe(true);
  });
});

describe('page classification and listing', () => {
  it('recognises the login page by URL and login form', () => {
    const doc = parseHtml('<form name="loginform" action="login.jsp"><input name="stid"><input name="pwd"></form>');
    expect(isLoginPage(doc, 'https://cg.hnu.edu.cn/indexcs/simple.jsp?loginErr=0')).toBe(true);
    expect(isLoginPage(parseHtml('<p>hello</p>'), 'https://cg.hnu.edu.cn/indexcs/simple.jsp')).toBe(true);
    expect(isLoginPage(parseHtml('<p>hello</p>'), 'https://cg.hnu.edu.cn/assignment/list')).toBe(false);
  });

  it('parses a fallback question list and detects the assignment title', () => {
    const html = `
      <html><head><title>第一次作业 - 课程作业</title></head><body>
        <span class="course-name">数据结构</span>
        <h2 class="assignment-title">第一次作业</h2>
        <ul>
          <li><a href="/assignment/problem?id=1">1. 单选题：复杂度</a></li>
          <li><a href="/assignment/problem?id=2">2. 编程题：两数之和</a></li>
        </ul>
      </body></html>`;
    const list = extractAssignmentList(html, 'https://cg.hnu.edu.cn/assignment/100');
    expect(list.title).toBe('第一次作业');
    expect(list.courseName).toBe('数据结构');
    expect(list.items).toHaveLength(2);
    expect(list.items[0].questionUrl).toBe('https://cg.hnu.edu.cn/assignment/problem?id=1');
    expect(list.items[0].title).toContain('单选题');
  });

  it('classifies a question detail page', () => {
    const html = `<html><head><title>题目</title></head><body>
      <div class="problem-title">编程题：A+B</div>
      <div class="problem-content"><p>输入两个整数，输出它们的和。</p></div>
    </body></html>`;
    const kind = extractPageClassification(html, 'https://cg.hnu.edu.cn/assignment/problem?id=5');
    expect(kind.kind).toBe('question');
    expect(kind.login).toBe(false);
  });

  it('finds the next-page link without following javascript placeholders', () => {
    const html = `<nav><a href="javascript:void(0)">下一页</a><a href="?page=1">上一页</a><a class="next" href="?page=3">下一页</a></nav>`;
    expect(findNextPageUrl(html, 'https://cg.hnu.edu.cn/assignment/list?page=2')).toBe(
      'https://cg.hnu.edu.cn/assignment/list?page=3'
    );
    expect(findNextPageUrl('<a href="#">下一页</a>', 'https://cg.hnu.edu.cn/assignment/list?page=2')).toBeNull();
  });

  it('recognizes a fileUploadList.jsp question and assigns ZIP delivery', () => {
    const html = `
      <html><body>
        <ol class="breadcrumb">
          <li class="breadcrumb-item"><a href="/">首页</a></li>
          <li class="breadcrumb-item active">作业十：文件上传</li>
        </ol>
        <div id="cgcode_description-content">
          <p>请提交实验源代码与说明文档。</p>
          <p>上传要求：将所有文件打包为 zip 后上传，压缩包内包含 main.cpp 与 README.md。</p>
        </div>
      </body></html>`;
    const detail = extractQuestionDetail(
      html,
      'https://cg.hnu.edu.cn/assignment/fileUploadList.jsp?proNum=1&assignID=1645'
    );
    expect(detail.type).toBe('file-upload');
    expect(detail.delivery).toBe('zip');
    expect(detail.title).toBe('作业十：文件上传');
    expect(detail.contentText).toContain('请提交实验源代码与说明文档');
    expect(detail.contentText).toContain('上传要求');
    expect(detail.codeTemplate).toBe('');
  });

  it('keeps crawling on the site origin and its https subdomains', () => {
    expect(isSameSiteUrl('https://cg.hnu.edu.cn/assignment/1')).toBe(true);
    expect(isSameSiteUrl('https://course.hnu.edu.cn/a')).toBe(true);
    expect(isSameSiteUrl('http://course.hnu.edu.cn/a')).toBe(false);
    expect(isSameSiteUrl('https://evil-hnu.edu.cn/a')).toBe(false);
    expect(isSameSiteUrl('https://example.com/a')).toBe(false);
  });

  it('infers common question types from labels', () => {
    const doc = parseHtml('<p>x</p>');
    expect(inferQuestionType('编程题', '', '', [], doc)).toBe('programming');
    expect(inferQuestionType('程序填空题', '', '', [], doc)).toBe('code-fill');
    expect(inferQuestionType('判断题', '', '', [], doc)).toBe('true-false');
    expect(inferQuestionType('多选题', '', '', [], doc)).toBe('multiple-choice');
    expect(inferQuestionType('', '简答题：说明栈的特点', '', [], doc)).toBe('short-answer');
    expect(inferQuestionType('', '计算题：求时间复杂度', '', [], doc)).toBe('calculation');
  });
});
