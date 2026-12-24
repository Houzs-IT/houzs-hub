// How staff really ask for help, in Chinese, Malay and a mix. The right guide must come first, and a question that is not
// about the hub must find none.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HOWTO_GUIDES, rank } from "../src/services/mcp/howto/index.ts";

const NOT_ABOUT_THE_HUB = ["今天天气怎么样", "帮我写一首诗", "午餐吃什么", "怎么请假", "工资什么时候发", "下雨了", "我想去日本", "cuaca hari ini", "你好", "怎么做", "谢谢你的帮忙", "公司地址在哪里", "怎么申请年假", "这个月业绩多少", "帮我订机票", "订午餐", "发票怎么开给客户", "nak mohon cuti"];
const QUESTIONS = {
  "book-meeting-room": ["帮我订明天下午三点会议室,请 Ali 和 Mei Ling", "怎么预订会议室", "我要约个会", "今天哪间会议室有空", "book 会议室 macam mana", "安排一个线上会议", "nak book bilik meeting esok pukul 3", "macam mana nak tempah bilik mesyuarat", "我想订一间房间开会", "下周一要用会议室,怎么弄", "tolong tempahkan bilik untuk esok"],
  "change-cancel-meeting": ["会议改时间怎么做", "把明天的会议取消", "会议改到四点", "macam mana nak batalkan mesyuarat", "取消下午的会议", "会议要延后一小时", "macam mana nak tukar masa mesyuarat"],
  "assign-ticket": ["怎么把单派给 Wei Ming", "把这张单转给 Ali", "工单怎么分配", "换负责人", "tukar ticket ni ke Ali", "macam mana nak bagi tiket kat orang lain", "这张工单要交给 Mei Ling 处理", "把 HC-0042 派给 Ali", "怎么改派工单"],
  "report-it-problem": ["怎么开一张单", "电脑坏了要报修", "帮我开个工单", "系统有问题怎么报", "nak buat tiket baru", "同事打电话来说打印机坏了,怎么登记", "怎么新建工单", "nak lapor masalah printer"],
  "change-ticket-status": ["怎么把单改成处理中", "工单状态怎么改", "macam mana tukar status tiket", "怎么把工单标成已完成", "把状态改成等待回复", "tukar tiket ni ke done", "ticket ni ke testing"],
  "follow-up-ticket": ["怎么回复报单的人", "怎么加内部备注", "nak balas reporter", "想在工单里留言给报单人", "怎么回复客户的工单"],
  "close-ticket": ["怎么关掉这张单", "工单怎么关闭", "macam mana nak tutup tiket", "这张单做完了要怎么关", "怎么把工单关了"],
  "view-system-billing": ["怎么查账单", "查一下账单", "帮我查这个月的账单", "怎么找账单", "怎么开账单", "怎么改账单状态"],
  "find-tickets": ["怎么找旧的工单", "查一下我的单", "nak cari tiket lama", "怎么搜索以前的工单", "哪里可以看全部工单"],
};

for (const [guideId, questions] of Object.entries(QUESTIONS)) {
  test(`${guideId}: found from everyday questions`, () => {
    for (const question of questions) assert.equal(rank(HOWTO_GUIDES, question)[0]?.item.id, guideId, question);
  });
}

test("a question that is not about the hub finds no guide", () => {
  for (const question of NOT_ABOUT_THE_HUB) assert.deepEqual(rank(HOWTO_GUIDES, question).map((match) => match.item.id), [], question);
});

// Words that hold a ticket or meeting word inside another word.
test("a question about something else is not sent to a ticket or meeting guide", () => {
  const first = (question) => rank(HOWTO_GUIDES, question)[0]?.item.id;
  for (const question of ["工单相关的报表在哪里看", "怎么在菜单关闭通知"]) assert.notEqual(first(question), "close-ticket", question);
  for (const question of ["会议室改名", "把会议室改名"]) assert.notEqual(first(question), "change-cancel-meeting", question);
  for (const [question, guide] of [["取消大约三点的会议", "change-cancel-meeting"], ["取消跟 Ali 相关的会议", "change-cancel-meeting"], ["到时候会议取消怎么办", "change-cancel-meeting"], ["这张单大约什么时候关", "close-ticket"]]) assert.ok(rank(HOWTO_GUIDES, question).some((match) => match.item.id === guide), question);
  for (const question of ["大约什么时候会修好", "改一下用户状态"]) assert.equal(first(question), undefined, question);
});

test("words in between are allowed only within a short stretch, and only in order", () => {
  const ids = (question) => rank(HOWTO_GUIDES, question).map((match) => match.item.id);
  assert.ok(ids("开明天要用的单").includes("report-it-problem"));
  assert.ok(!ids("单子上写着今天要开").includes("report-it-problem"));
  assert.ok(!ids("开了一家很大很大的新店在市中心那边然后收到一张单").includes("report-it-problem"));
});
