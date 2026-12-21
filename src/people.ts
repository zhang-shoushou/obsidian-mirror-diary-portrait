// ============================================================
// 镜像 · 日记画像系统 — 人物识别与关系过滤
// ------------------------------------------------------------
// 只收录日记作者在现实生活中真实互动的人。
// 判断分两层：
//   1) 词形层：排除地名、机构、产品/技术词、活动、一般名词、
//      泛称身份与书影音/历史/梦境角色；
//   2) 上下文层：要求人物在日记里处于真实的对话、见面、同行、
//      消息、帮助、陪伴等互动位置，而不是仅被提到。
// 两层结合，避免只靠黑名单或只靠提示词。
// ============================================================

import type {
	CorrectionRecord,
	DiaryEntry,
	EmotionCategory,
	FrequencyRecord,
	PersonMention,
	PersonProfile,
	PluginData,
} from './types';

// ---- 常见姓氏（仅用于判断昵称/姓名形态，不作为唯一收录依据） ----

function makeLookup(words: Iterable<string>): Record<string, true> {
	const out: Record<string, true> = {};
	for (const word of words) out[word] = true;
	return out;
}

const SURNAMES = makeLookup(
	'李王张刘陈杨赵黄周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武乔贺赖龚文向代韦覃莫农麦蒙蓝庞岑甘凌樊兰游阳容古梅裴来'.split(''),
);

const COMPOUND_SURNAMES = [
	'欧阳', '司马', '上官', '诸葛', '东方', '皇甫', '尉迟', '公孙', '慕容', '夏侯',
	'宇文', '长孙', '司徒', '司空', '端木', '轩辕', '令狐', '钟离', '闻人', '赫连',
	'澹台', '公冶', '宗政', '濮阳', '淳于', '单于', '太叔', '申屠', '公羊', '乐正',
	'拓跋',
];

// ---- 亲属称谓（允许保留真实亲属关系） ----

const KINSHIP_TERMS = makeLookup([
	'妈妈', '爸爸', '母亲', '父亲', '爸妈', '爷爷', '奶奶', '外公', '外婆', '姥姥',
	'姥爷', '姥娘', '哥哥', '姐姐', '弟弟', '妹妹', '大哥', '大姐', '二哥', '二姐',
	'三哥', '三姐', '叔叔', '阿姨', '伯伯', '伯母', '舅舅', '舅妈', '舅母', '姑姑',
	'姑妈', '姑父', '姨妈', '姨父', '姨夫', '婶婶', '婶子', '嫂子', '嫂嫂', '姐夫',
	'妹夫', '弟妹', '表哥', '表姐', '表弟', '表妹', '堂哥', '堂姐', '堂弟', '堂妹',
	'侄子', '侄女', '外甥', '外甥女', '孙女', '孙子', '儿子', '女儿', '儿媳', '女婿',
	'老婆', '老公', '妻子', '丈夫', '媳妇', '爱人', '男朋友', '女朋友', '男友', '女友',
	'前男友', '前女友', '前任', '婆婆', '公公', '岳父', '岳母', '丈母娘', '老丈人',
	'亲家', '老妈', '老爸', '继母', '继父', '养母', '养父', '干妈', '干爸', '干爹',
	'大姨', '小姨', '大伯', '二伯', '三伯', '二叔', '小叔', '大舅', '小舅', '大姑',
	'小姑', '大娘', '大爷', '大妈', '亲妈', '亲爸', '亲哥', '亲姐', '亲弟', '亲妹',
	'闺女', '老伴', '媳妇儿', '女儿', '儿子',
	'妈', '爸', '哥', '姐', '弟', '妹', '爷', '奶', '姨', '叔', '舅', '姑', '婶',
]);

const ADDRESS_SUFFIXES = [
	'老师', '医生', '大夫', '师傅', '师兄', '师姐', '师弟', '师妹', '同学', '同事',
	'朋友', '前辈', '领导', '经理', '阿姨', '叔叔', '伯伯', '姑姑', '舅舅', '婶婶',
	'嫂子', '姐夫', '妹夫', '哥哥', '姐姐', '弟弟', '妹妹',
	'哥', '姐', '总', '叔', '姨', '爷', '奶', '弟', '妹', '兄',
].sort((a, b) => b.length - a.length);

// 泛称身份：没有具体姓名/稳定称呼时，不单独作为人物节点
const GENERIC_ROLE_TERMS = makeLookup([
	'朋友', '同事', '同学', '老师', '教师', '教授', '讲师', '学生', '医生', '大夫',
	'护士', '律师', '工程师', '程序员', '设计师', '领导', '老板', '经理', '主管',
	'总监', '主任', '校长', '院长', '师傅', '前辈', '后辈', '学长', '学姐', '学弟',
	'学妹', '室友', '舍友', '邻居', '亲戚', '家人', '家长', '孩子', '小孩', '大人',
	'老人', '男生', '女生', '男人', '女人', '男孩', '女孩', '帅哥', '美女', '小姐姐',
	'小哥哥', '大佬', '大神', '老大', '兄弟', '姐妹', '哥们', '姐们', '亲爱的',
	'宝贝', '宝宝', '网友', '粉丝', '路人', '陌生人', '客人', '客户', '员工', '同事',
	'好朋友', '老朋友', '老同学', '老同事', '男同事', '女同事', '男同学', '女同学',
	'班主任', '辅导员', '店长', '司机', '厨师', '保安', '保洁', '前台', '客服',
]);

// 地名、国家/地区、常见景点
const PLACE_WORDS = makeLookup([
	'中国', '美国', '日本', '韩国', '英国', '法国', '德国', '意大利', '西班牙', '葡萄牙',
	'荷兰', '比利时', '瑞士', '瑞典', '挪威', '丹麦', '芬兰', '俄罗斯', '乌克兰', '波兰',
	'土耳其', '印度', '巴基斯坦', '泰国', '越南', '老挝', '柬埔寨', '缅甸', '马来西亚',
	'新加坡', '印度尼西亚', '菲律宾', '澳大利亚', '新西兰', '加拿大', '墨西哥', '巴西',
	'阿根廷', '智利', '埃及', '南非', '沙特', '伊朗', '伊拉克', '以色列', '希腊', '奥地利',
	'捷克', '匈牙利', '爱尔兰', '冰岛', '迪拜', '巴黎', '伦敦', '纽约', '东京', '首尔',
	'北京', '上海', '天津', '重庆', '广州', '深圳', '杭州', '南京', '苏州', '成都', '武汉',
	'西安', '长沙', '郑州', '青岛', '大连', '厦门', '福州', '济南', '合肥', '昆明', '南昌',
	'贵阳', '太原', '石家庄', '沈阳', '哈尔滨', '长春', '南宁', '海口', '兰州', '西宁',
	'银川', '乌鲁木齐', '呼和浩特', '拉萨', '香港', '澳门', '台湾', '台北', '高雄', '珠海',
	'佛山', '东莞', '中山', '惠州', '江门', '湛江', '汕头', '潮州', '揭阳', '茂名', '肇庆',
	'清远', '韶关', '河源', '梅州', '汕尾', '阳江', '云浮', '无锡', '常州', '徐州', '南通',
	'连云港', '淮安', '盐城', '扬州', '镇江', '泰州', '宿迁', '宁波', '温州', '嘉兴', '湖州',
	'绍兴', '金华', '衢州', '舟山', '台州', '丽水', '芜湖', '蚌埠', '淮南', '马鞍山', '淮北',
	'铜陵', '安庆', '黄山', '滁州', '阜阳', '宿州', '六安', '亳州', '池州', '宣城', '泉州',
	'莆田', '三明', '漳州', '南平', '龙岩', '宁德', '景德镇', '萍乡', '九江', '新余', '鹰潭',
	'赣州', '吉安', '宜春', '抚州', '上饶', '淄博', '枣庄', '东营', '烟台', '潍坊', '济宁',
	'泰安', '威海', '日照', '临沂', '德州', '聊城', '滨州', '菏泽', '洛阳', '开封', '平顶山',
	'安阳', '鹤壁', '新乡', '焦作', '濮阳', '许昌', '漯河', '三门峡', '南阳', '商丘', '信阳',
	'周口', '驻马店', '黄石', '十堰', '宜昌', '襄阳', '鄂州', '荆门', '孝感', '荆州', '黄冈',
	'咸宁', '随州', '株洲', '湘潭', '衡阳', '邵阳', '岳阳', '常德', '张家界', '益阳', '郴州',
	'永州', '怀化', '娄底', '江苏', '浙江', '广东', '山东', '河南', '河北', '湖南', '湖北',
	'四川', '福建', '安徽', '江西', '山西', '陕西', '甘肃', '青海', '辽宁', '吉林', '黑龙江',
	'云南', '贵州', '广西', '海南', '宁夏', '新疆', '西藏', '内蒙古', '西湖', '东湖', '太湖',
	'洞庭湖', '鄱阳湖', '峨眉山', '泰山', '黄山', '华山', '嵩山', '衡山', '恒山', '故宫',
	'长城', '天安门', '颐和园', '圆明园', '外滩', '迪士尼', '环球影城', '鼓浪屿', '丽江',
	'大理', '三亚', '桂林', '阳朔', '九寨沟', '崂山', '普陀山', '五台山', '武当山', '少林寺',
	'布达拉宫', '兵马俑', '长江', '黄河', '珠江', '淮河', '海河', '松花江', '黑龙江', '江南',
	'江北', '江边', '老家', '家乡', '公司', '学校', '医院', '宿舍', '食堂', '办公室', '会议室',
	'图书馆', '公园', '商场', '超市', '地铁站', '火车站', '机场', '酒店', '餐厅', '咖啡馆',
	'健身房', '教室', '操场', '食堂', '菜市场', '小区', '社区', '城市', '农村', '乡下',
]);

// 产品、品牌、技术词
const TECH_WORDS = makeLookup([
	'deepseek', 'chatgpt', 'openai', 'gpt', 'claude', 'gemini', 'copilot', 'cursor',
	'obsidian', 'notion', 'excel', 'word', 'powerpoint', 'wps', 'feishu', 'dingtalk',
	'iphone', 'ipad', 'macbook', 'mac', 'ios', 'android', 'windows', 'linux', 'ubuntu',
	'python', 'java', 'javascript', 'typescript', 'react', 'vue', 'node', 'nodejs', 'npm',
	'docker', 'kubernetes', 'git', 'github', 'gitlab', 'sql', 'mysql', 'redis', 'html',
	'css', 'json', 'yaml', 'markdown', 'api', 'sdk', 'cli', 'gui', 'app', 'apps', 'ai',
	'ppt', 'pdf', 'vscode', 'figma', 'photoshop', 'bilibili', 'youtube', 'google', 'apple',
	'microsoft', 'amazon', 'meta', 'twitter', 'facebook', 'instagram', 'tiktok', 'wechat',
	'qq', 'wifi', 'bluetooth', 'github', 'chatgpt', 'deepseek',
	'微信', '支付宝', '淘宝', '京东', '美团', '抖音', '小红书', '微博', '知乎', '豆瓣',
	'网易云', '飞书', '钉钉', '腾讯', '阿里', '阿里巴巴', '百度', '华为', '小米', '苹果',
	'三星', '索尼', '微软', '谷歌', '字节', '字节跳动', '快手', '拼多多', '携程', '饿了么',
	'滴滴', '高德', '哔哩哔哩', 'b站', '公众号', '视频号', '小程序', '朋友圈',
	'代码', '程序', '算法', '模型', '接口', '服务器', '数据库', '缓存', '部署', '测试',
	'上线', '需求', '文档', '配置', '版本', '插件', '系统', '功能', '页面', '软件', '应用',
	'手机', '电脑', '平板', '耳机', '键盘', '鼠标', '屏幕', '电池', '网络', '蓝牙',
	'文件', '文件夹', '目录', '数据', '日志', '报错', '异常', '前端', '后端', '客户端',
	'服务端', '框架', '组件', '模块', '函数', '变量', '参数', '环境', '终端', '命令行',
	'浏览器', '引擎', '芯片', '显卡', '内存', '硬盘', '云盘', '网盘', '账号', '密码',
	'登录', '注册', '更新', '下载', '安装', '卸载', '截图', '录音', '直播', '播客',
	'公众号', '表情包', '二维码', '链接', '网址', '邮件', '邮箱', '短信', '电话',
]);

// 活动、事件、一般名词、时间与常用词
const COMMON_NON_PERSON_WORDS = makeLookup([
	// 活动 / 事件
	'会议', '开会', '活动', '聚会', '聚餐', '约饭', '约会', '生日', '派对', '婚礼', '葬礼',
	'旅行', '旅游', '出差', '度假', '露营', '徒步', '爬山', '演唱会', '音乐会', '展览',
	'演出', '比赛', '考试', '面试', '笔试', '培训', '课程', '上课', '下课', '加班', '值班',
	'健身', '跑步', '游泳', '瑜伽', '冥想', '读书', '学习', '工作', '项目', '作业', '论文',
	'答辩', '体检', '看病', '手术', '搬家', '装修', '购物', '逛街', '吃饭', '晚饭', '午饭',
	'早饭', '夜宵', '咖啡', '电影', '电视剧', '小说', '文章', '视频', '图片', '照片', '音乐',
	'歌曲', '游戏', '剧本杀', '密室', '桌游', '麻将', '羽毛球', '篮球', '足球', '乒乓球',
	'网球', '滑雪', '滑板', '骑行', '摄影', '画画', '唱歌', '追剧', '综艺', '动漫', '漫画',
	'新闻', '故事', '节目', '热搜', '朋友圈', '刷手机', '熬夜', '睡觉', '休息', '放假',
	'读书会', '分享会', '讨论会', '班会', '例会', '年会', '晚会', '茶话会', '交流会', '讲座',
	'假期', '周末', '春节', '元旦', '中秋', '国庆', '圣诞', '情人节', '七夕', '寒假', '暑假',
	// 抽象名词 / 日常名词
	'今天', '昨天', '明天', '后天', '前天', '现在', '以前', '以后', '之前', '之后', '当年',
	'当时', '最近', '刚才', '刚刚', '早上', '上午', '中午', '下午', '晚上', '夜里', '半夜',
	'凌晨', '每天', '天天', '年年', '月月', '日日', '星期', '月份', '年份', '小时', '分钟',
	'时间', '时候', '时刻', '时期', '阶段', '期间', '然后', '于是', '因为', '所以', '但是',
	'虽然', '不过', '而且', '或者', '如果', '假如', '要是', '只要', '只有', '除了', '关于',
	'对于', '至于', '由于', '为了', '根据', '按照', '通过', '经过', '随着', '作为', '以及',
	'并且', '甚至', '尤其', '特别', '非常', '十分', '比较', '相当', '马上', '立刻', '突然',
	'忽然', '渐渐', '慢慢', '悄悄', '默默', '静静', '偷偷', '常常', '经常', '总是', '一直',
	'从来', '从不', '偶尔', '有时', '一起', '一块', '一下', '一点', '一些', '很多', '许多',
	'不少', '全部', '所有', '每个', '每次', '大家', '别人', '自己', '我们', '你们', '他们',
	'她们', '它们', '有人', '没人', '任何人', '一个人', '这个', '那个', '这些', '那些',
	'这样', '那样', '这里', '那里', '这边', '那边', '什么', '怎么', '为什么', '哪里', '哪个',
	'多少钱', '几个', '一个', '两个', '三个', '一位', '一名', '事情', '东西', '问题', '答案',
	'办法', '方法', '方式', '方向', '目标', '计划', '决定', '选择', '机会', '经验', '能力',
	'习惯', '性格', '关系', '感情', '生活', '人生', '世界', '社会', '环境', '情况', '结果',
	'过程', '原因', '理由', '条件', '基础', '重点', '关键', '细节', '内容', '信息', '消息',
	'想法', '思想', '念头', '记忆', '回忆', '梦境', '梦想', '希望', '期待', '努力', '坚持',
	'改变', '成长', '进步', '成功', '失败', '错误', '缺点', '优点', '优势', '劣势', '压力',
	'焦虑', '紧张', '害怕', '担心', '失望', '难过', '伤心', '开心', '快乐', '高兴', '兴奋',
	'幸福', '满足', '平静', '放松', '舒服', '疲惫', '劳累', '孤独', '寂寞', '委屈', '生气',
	'愤怒', '烦躁', '无奈', '遗憾', '后悔', '感谢', '感激', '抱歉', '对不起', '没关系',
	'谢谢', '你好', '再见', '拜拜', '早安', '晚安', '加油', '辛苦', '好的', '行吧', '算了',
	'没事', '当然', '确实', '其实', '本来', '原来', '后来', '最后', '首先', '其次', '另外',
	'此外', '总之', '总结', '结论', '建议', '提醒', '注意', '小心', '等等', '云云', '之类',
	'什么的', '之一', '这次', '那次', '下次', '上次', '本周', '上周', '下周', '这个月',
	'上个月', '下个月', '今年', '去年', '明年', '大学', '高中', '初中', '小学', '中学',
	'学校', '学院', '专业', '课堂', '教室', '作业', '成绩', '分数', '毕业', '入学', '上班',
	'下班', '公司', '单位', '同事', '领导', '老板', '经理', '主管', '员工', '客户', '产品',
	'需求', '方案', '报告', '汇报', '邮件', '电话', '电脑', '手机', '平板', '耳机', '键盘',
	'鼠标', '屏幕', '电池', '充电', '文件', '文件夹', '数据', '代码', '程序', '软件', '应用',
	'系统', '功能', '页面', '界面', '按钮', '版本', '更新', '下载', '安装', '配置', '环境',
	'服务器', '数据库', '接口', '模型', '算法', '测试', '上线', '部署', '开发', '设计',
	'运营', '市场', '销售', '财务', '人事', '行政', '前台', '客服', '保安', '保洁', '司机',
	'厨师', '店长', '快递', '外卖', '医院', '医生', '护士', '药店', '药品', '生病', '感冒',
	'发烧', '咳嗽', '头疼', '肚子疼', '牙疼', '挂号', '住院', '手术', '吃饭', '早饭', '午饭',
	'晚饭', '夜宵', '零食', '水果', '蔬菜', '米饭', '面条', '饺子', '火锅', '烧烤', '奶茶',
	'咖啡', '饮料', '啤酒', '白酒', '红酒', '喝水', '做饭', '洗碗', '打扫', '卫生', '洗衣服',
	'晾衣服', '购物', '逛街', '超市', '商场', '菜市场', '网上', '包装', '礼物', '蛋糕',
	'蜡烛', '祝福', '派对', '聚会', '聚餐', '婚礼', '葬礼', '旅行', '旅游', '出差', '度假',
	'露营', '徒步', '爬山', '公园', '景点', '酒店', '民宿', '机票', '火车', '高铁', '地铁',
	'公交', '出租', '打车', '开车', '堵车', '迷路', '导航', '地图', '门票', '拍照', '合影',
	'自拍', '照片', '视频', '电影院', '演唱会', '音乐会', '展览', '博物馆', '图书馆', '书店',
	'健身房', '运动', '跑步', '游泳', '健身', '瑜伽', '篮球', '足球', '羽毛球', '乒乓球',
	'网球', '游戏', '桌游', '麻将', '剧本杀', '密室', '追剧', '综艺', '动漫', '漫画', '音乐',
	'唱歌', 'ktv', '酒吧', '清吧', '咖啡馆', '餐厅', '饭店', '食堂', '宿舍', '租房', '搬家',
	'装修', '家具', '电器', '衣服', '鞋子', '包包', '化妆', '护肤', '理发', '洗头', '洗澡',
	'睡觉', '失眠', '熬夜', '做梦', '噩梦', '早起', '闹钟', '起床', '洗漱', '刷牙', '出门',
	'回家', '路上', '迟到', '请假', '值班', '休息', '放假', '周末', '假期', '节日', '春节',
	'元旦', '中秋', '国庆', '圣诞', '情人节', '七夕',
	// 常见与姓氏撞车的普通词
	'高兴', '高度', '高级', '高速', '高铁', '高中', '高考', '高手', '高层', '高大', '高低',
	'高贵', '高效', '高原', '高尔夫', '高跟鞋', '马路', '马桶', '马克', '马克思', '马拉松',
	'马甲', '马匹', '马虎', '马车', '白天', '白色', '白菜', '白酒', '白糖', '白云', '白发',
	'白领', '白痴', '空白', '雪白', '许多', '许可', '也许', '少许', '允许', '经常', '常常',
	'常规', '常见', '常识', '正常', '非常', '日常', '平常', '通常', '方向', '方法', '方式',
	'方便', '方面', '方案', '方针', '地方', '对方', '双方', '前方', '后方', '立方', '平方',
	'官方', '西方', '东方', '南方', '北方', '大方', '石头', '石油', '石桥', '石榴', '石灰',
	'宝石', '钻石', '金钱', '金色', '金属', '金鱼', '黄金', '现金', '资金', '奖金', '基金',
	'金牌', '金融', '金店', '钱包', '钱财', '赚钱', '花钱', '省钱', '付钱', '价钱', '有钱',
	'没钱', '交钱', '汤圆', '鸡汤', '喝汤', '汤面', '容易', '轻易', '交易', '贸易', '简易',
	'不易', '黎明', '程度', '程序', '过程', '课程', '工程', '日程', '行程', '路程', '远程',
	'编程', '流程', '章程', '于是', '任何', '任务', '任职', '任意', '责任', '信任', '担任',
	'前任', '现任', '主任', '万一', '万分', '千万', '百万', '一万', '万能', '万岁', '阶段',
	'片段', '手段', '一段', '这段', '那段', '路段', '时段', '雷雨', '打雷', '雷人', '地雷',
	'排雷', '雷同', '汪洋', '田野', '田地', '农田', '稻田', '田里', '生姜', '姜汤', '姜茶',
	'范围', '规范', '示范', '模范', '防范', '范例', '熊猫', '狗熊', '玩具熊', '陆地', '陆续',
	'大陆', '登陆', '着陆', '陆路', '内陆', '孔雀', '鼻孔', '毛孔', '瞳孔', '面孔', '健康',
	'康复', '小康', '安康', '毛病', '毛巾', '毛衣', '毛笔', '眉毛', '羽毛', '毛茸茸', '秦朝',
	'秦腔', '江南', '江北', '江边', '江湖', '江山', '长江', '珠江', '丽江', '江苏', '江西',
	'江门', '浙江', '江里', '历史', '史诗', '史料', '史上', '史书', '史前', '顾客', '顾问',
	'照顾', '回顾', '顾虑', '顾及', '不顾', '光顾', '候选', '候车', '气候', '龙头', '龙虾',
	'龙卷风', '恐龙', '乌龙', '水龙头', '龙眼', '龙舟', '武装', '武术', '武力', '武器',
	'武汉', '武功', '练武', '威武', '乔迁', '乔木', '贺卡', '祝贺', '庆贺', '贺礼', '依赖',
	'赖床', '耍赖', '信赖', '抵赖', '文章', '文字', '文化', '文学', '文件', '文档', '文明',
	'文艺', '文具', '课文', '作文', '语文', '英文', '中文', '正文', '原文', '文案', '文本',
	'文凭', '文人', '今天', '明天', '昨天', '周末', '银行', '学校', '医院', '图书馆', '公司',
	'集团', '团队', '部门', '小组', '项目组', '中心', '协会', '学会', '基金会', '俱乐部',
	'社团', '学生会', '工会', '政府', '法院', '检察院', '派出所', '公安局', '居委会',
	'委员会', '平台', '网站', '论坛', '房间', '书店', '公园', '广场', '商场', '超市', '餐厅',
	'饭店', '酒店', '宾馆', '咖啡馆', '奶茶店', '健身房', '教室', '办公室', '会议室',
	'火车站', '地铁站', '机场', '车站', '码头', '景点', '景区', '寺庙', '教堂', '工作室',
	'事务所', '实验室', '研究所', '研究院', '动物园', '植物园', '博物馆', '体育馆',
	// 单字/常见泛词（避免被误当姓名）
	'很', '太', '最', '更', '挺', '比', '较', '非', '不', '没', '别', '再', '又', '也',
	'都', '就', '才', '还', '只', '很累', '很忙', '很好', '不错', '可爱', '漂亮', '帅',
	'聪明', '善良', '温柔', '厉害', '棒', '优秀',
	// 叠词副词 / 常见“小X、老X”普通词，避免被当成昵称
	'明明', '刚刚', '常常', '天天', '慢慢', '默默', '静静', '悄悄', '渐渐', '偷偷', '处处',
	'时时', '样样', '件件', '点点', '滴滴', '星星', '仅仅', '偏偏', '往往', '好好', '人人',
	'事事', '年年', '月月', '日日', '刚刚', '时时', '处处', '种种', '个个', '家家', '户户',
	'小时', '小心', '小区', '小组', '小学', '小事', '小结', '小偷', '小吃', '小费', '小票',
	'小样', '小气', '小看', '小睡', '小聚', '小病', '小伤', '小号', '小编', '小伙伴', '小游戏',
	'小视频', '小卖部', '小超市', '小饭馆', '小餐馆', '小家伙', '小夜曲', '小提琴', '小笼包',
	'小饼干', '小蛋糕', '小礼物', '小惊喜', '小问题', '小毛病', '小地方', '小城市', '小县城',
	'小村庄', '小公园', '小河边', '小摊', '小摊贩', '小贩', '小屋', '小道', '小路', '小河',
	'小山', '小雨', '小雪', '小风', '小鸟', '小猫', '小狗', '小鱼', '小花', '小草', '小树',
	'老师', '老板', '老家', '老实', '老虎', '老鼠', '老乡', '老伴', '老子', '老人', '老年',
	'老友', '老早', '老是', '老远', '老外', '老式', '老派', '老套', '老练', '老成', '老手',
	'老将', '老字号', '老地方', '老样子', '老毛病', '老百姓', '老太太', '老大爷', '老奶奶',
	'阿拉伯', '阿拉', '阿司匹林', '阿婆', '阿公',
	// 常见普通动词/动宾短语，避免被当成姓名
	'搬家', '加班', '出差', '上班', '下班', '上课', '下课', '开会', '看病', '逛街', '散步',
	'聊天', '说话', '吃饭', '喝酒', '睡觉', '起床', '洗漱', '洗澡', '洗头', '做饭', '洗碗',
	'打扫', '购物', '买单', '付钱', '取快递', '拿快递', '点外卖', '打车', '开车', '堵车',
	// 抽象概念 / 心理与身体状态
	'情绪', '精力', '睡眠', '饮食', '天气', '心情', '状态', '精神', '心理', '身体', '脑子',
	'心思', '态度', '观念', '三观', '边界', '底线', '原则', '标准', '要求', '欲望', '冲动',
	'本能', '直觉', '潜意识', '意识', '注意力', '专注力', '记忆力', '意志力', '自控力', '执行力',
	'行动力', '效率', '质量', '水平', '技能', '知识', '智慧', '情商', '智商', '心态', '内心',
	'灵魂', '生命', '命运', '缘分', '运气', '气场', '能量', '磁场', '氛围', '气氛', '节奏',
	'风格', '气质', '形象', '外表', '外貌', '长相', '身材', '体重', '身高', '颜值', '声音',
	'语气', '语调', '眼神', '表情', '笑容', '眼泪', '呼吸', '心跳', '体温', '血压', '体力',
	'毅力', '耐心', '信心', '决心', '勇气', '安全感', '归属感', '幸福感', '成就感', '挫败感',
	'孤独感', '焦虑感', '压力感', '未来', '过去', '现在', '现实', '理想', '爱情', '亲情',
	'友情', '婚姻', '家庭', '事业', '学业', '人生', '意义', '价值', '自由', '责任', '义务',
	'权力', '权利', '规则', '制度', '文化', '传统', '社会', '环境', '自然', '世界', '宇宙',
]);

const NON_PERSON_EXACT = makeLookup([
	...Object.keys(PLACE_WORDS),
	...Object.keys(TECH_WORDS),
	...Object.keys(GENERIC_ROLE_TERMS),
	...Object.keys(COMMON_NON_PERSON_WORDS),
]);

// 常见历史/文学/影视角色样本，作为上下文证据之外的补充防线
const NON_REAL_PERSON_EXAMPLES = makeLookup([
	'王莽', '董贤', '冯异', '孔光', '林黛玉', '贾宝玉', '薛宝钗', '王熙凤', '贾母', '刘姥姥',
	'孙悟空', '猪八戒', '唐僧', '沙僧', '曹操', '刘备', '孙权', '关羽', '张飞', '诸葛亮',
	'赵云', '吕布', '貂蝉', '周瑜', '武松', '宋江', '林冲', '鲁智深', '罗辑', '叶文洁',
	'史强', '程心', '章北海', '哈利', '伏地魔', '邓布利多', '赫敏', '郭靖', '黄蓉', '杨过',
	'小龙女', '令狐冲', '乔峰', '段誉', '虚竹', '嬴政', '刘邦', '项羽', '李世民', '武则天',
	'康熙', '乾隆', '雍正', '宙斯', '奥丁', '雷神', '洛基', '灭霸', '钢铁侠', '蜘蛛侠',
]);

const NON_PERSON_PREFIX_RE = /^(?:这个|那个|什么|怎么|为什么|一个|一位|一名|可以|应该|已经|因为|所以|但是|虽然|如果|忽然|然后|或者|而且|不过|每天|今天|昨天|明天|现在|当时|以前|以后|开始|继续|可能|一定|觉得|以为|没有|不是|还是|就是|只是|一起|一下|一点|很多|特别|非常|比较|自己|别人|他们|我们|大家|有人|没人|任何|一些|部分|全部|其他|工作|时间|东西|事情|问题|关系|感觉|时候|地方|公司|项目|技术|数据|代码|功能|系统|配置|环境|开发|测试|上线|部署|小时|周末|星期|我的|你的|他的|她的|我|你|他|她|它|咱|您|帮|给|拿|带|买|做|写|读|看|听|吃|喝|玩|去|走|说|问|找|约|见|请|叫|陪|送|接|放|洗|收拾|处理|准备|完成|学习|上课|开会|加班|休息|睡觉|起床|出门|回家|路上|迟到|请假)/;

const NON_PERSON_SUFFIX_RE = /(?:省|市|区|县|镇|乡|村|屯|庄|街道|路|大道|大街|巷|弄|广场|公园|动物园|植物园|博物馆|图书馆|体育馆|购物中心|商场|超市|菜市场|医院|诊所|药店|银行|公司|集团|企业|工厂|工作室|事务所|学校|大学|学院|中学|小学|幼儿园|分校|校区|政府|法院|检察院|派出所|公安局|警察局|居委会|委员会|协会|学会|基金会|俱乐部|社团|学生会|工会|党委|党支部|部门|团队|小组|项目组|中心|研究所|研究院|实验室|平台|系统|软件|应用|网站|论坛|房间|宿舍|食堂|餐厅|饭店|酒店|宾馆|咖啡馆|奶茶店|健身房|教室|办公室|会议室|火车站|地铁站|机场|车站|码头|景点|景区|寺庙|教堂|品牌|型号|公司|活动|比赛|考试|面试|会议|聚会|派对|旅行|旅游|方案|计划|问题|项目|程序|代码|系统|功能|页面|版本|模型|算法|接口|文档|文件|数据|消息|电话|邮件|微信|手机|电脑|软件|应用|账号|密码|视频|电影|电视剧|小说|文章|故事|音乐|歌曲|游戏|漫画|动漫)$/;

const ADDRESS_BAD_STEMS = makeLookup([
	'男', '女', '老', '小', '大', '好', '新', '旧', '总', '副', '正', '主', '前', '后',
	'个', '位', '名', '这', '那', '我', '你', '他', '她', '的', '了', '着', '过',
	'和', '跟', '与', '及', '同', '给', '对', '为', '替', '帮', '问', '请', '叫',
	'送', '接', '陪', '带', '把', '被', '让', '我的', '一个', '一位', '一名', '这个', '那个', '这位',
	'那位', '某个', '数学', '语文', '英语', '物理', '化学', '生物', '历史', '地理', '政治',
	'体育', '美术', '音乐', '科学', '计算机', '信息', '班主任', '辅导员', '年级', '学校',
	'学院', '大学', '高中', '初中', '小学', '幼儿园', '培训', '补习', '机构', '公司', '部门',
	'项目', '产品', '技术', '运营', '市场', '销售', '行政', '人事', '财务', '法务', '客服',
	'前台', '保安', '保洁', '司机', '厨师', '店长', '客户', '团队', '小组', '领导', '同事',
	'朋友', '同学', '老师', '经理', '主管', '总监', '主任', '校长', '院长', '医生', '护士',
	'师傅', '前辈', '学长', '学姐', '室友', '邻居', '亲戚', '家人', '家长', '孩子', '男生',
	'女生', '大神', '大佬', '帅哥', '美女', '宝贝', '宝宝', '大家', '别人', '自己', '我们',
	'他们', '你们', '她们',
]);

const SINGLE_ADDRESS_BAD_NEXT = makeLookup([
	'是', '结', '理', '统', '裁', '量', '额', '部', '之', '共', '体', '数', '计', '和', '会',
	'工', '厂', '店', '台', '局', '队', '群', '中', '心', '校', '长', '书', '记', '监', '管',
	'们', '俩', '弟', '妹', '哥', '姐', '父', '母', '妈', '爸', '婆', '公',
]);

const SINGLE_ADDRESS_ALLOWED_NEXT = '的说问要让给我你他她它在去来今昨明又也还很太真不没有的了啊呀吧呢好早晚帮请把被叫找约陪带送接等看吃喝玩聊谈笑哭走回进出';

const NICKNAME_PREFIXES = makeLookup(['小', '老', '阿', '大', '胖', '肥', '二', '三', '四']);
const SINGLE_KINSHIP = makeLookup('妈爸哥姐弟妹姨叔舅姑爷奶婶'.split(''));

const LATIN_TECH_RE = /^(?:ai|api|app|apps|sdk|cli|gui|ui|ux|ios|os|pc|qq|ok|hi|hello|hey|bye|ppt|pdf|excel|word|sql|html|css|js|ts|json|git|npm|url|http|https|wifi|vip|diy|ceo|cto|hr|kpi|roi|gdp|cpu|gpu|ram|rom|usb|hd|4k|5g)$/i;

// ---- 文本工具 ----

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizePersonName(raw: unknown): string {
	if (typeof raw !== 'string') return '';
	let name = raw.trim();
	name = name.replace(/^["'“”‘’《》「」『』【】\u005b\u005d()（）·,.，。!！?？:：;；、~～\-\s]+/, '');
	name = name.replace(/["'“”‘’《》「」『』【】\u005b\u005d()（）·,.，。!！?？:：;；、~～\-\s]+$/, '');
	// 中文名去掉姓名之间的空格；英文名保留单个空格
	if (/[\u4e00-\u9fff]/.test(name)) {
		name = name.replace(/\s+/g, '');
	} else {
		name = name.replace(/\s+/g, ' ').trim();
	}
	return name;
}

export function isKinshipName(name: string): boolean {
	return KINSHIP_TERMS[name] === true;
}

function addressStemOf(name: string): string | null {
	for (const suffix of ADDRESS_SUFFIXES) {
		if (name.length > suffix.length && name.endsWith(suffix)) {
			return name.slice(0, -suffix.length);
		}
	}
	return null;
}

function isNicknameShape(name: string): boolean {
	if (name.length === 2 && name[0] === name[1]) return true;
	if (name.length === 2 && NICKNAME_PREFIXES[name[0]!] === true && /[\u4e00-\u9fff]/.test(name[1]!)) return true;
	if (name.length === 3 && NICKNAME_PREFIXES[name[0]!] === true) return true;
	return false;
}

function startsWithSurname(name: string): boolean {
	if (COMPOUND_SURNAMES.some((s) => name.startsWith(s))) return true;
	return SURNAMES[name[0] ?? ''] === true;
}

function isLikelyLatinPersonName(name: string): boolean {
	if (/^阿[A-Za-z][A-Za-z'.-]{1,15}$/.test(name)) return true;
	if (!/^[A-Za-z][A-Za-z'.-]{1,19}$/.test(name)) return false;
	if (LATIN_TECH_RE.test(name)) return false;
	if (TECH_WORDS[name.toLowerCase()] === true) return false;
	// 全大写缩写通常不是人的昵称（AI/OK/PPT…）
	if (/^[A-Z]{2,}$/.test(name)) return false;
	return true;
}

function isGenericNonPerson(name: string): boolean {
	if (NON_PERSON_EXACT[name] === true) return true;
	if (NON_PERSON_PREFIX_RE.test(name)) return true;
	if (NON_PERSON_SUFFIX_RE.test(name)) return true;
	if (/(?:们|的|了|着|过|吗|呢|吧|啊|呀|嘛|哦|啦|哈|等)$/.test(name)) return true;
	if (/[我你他她它的了着吗呢吧啊呀嘛哦啦]/.test(name)) return true;
	if (/[\dA-Za-z]/.test(name) && /[\u4e00-\u9fff]/.test(name)) return true;
	return false;
}

function containsMergedPair(name: string): boolean {
	// 识别“王和小张 / 小张跟老王”这种被并列句切坏的名字，同时保留“王和平”等真实姓名
	for (const conj of ['和', '跟', '与', '同']) {
		let idx = name.indexOf(conj, 1);
		while (idx !== -1) {
			const right = name.slice(idx + 1);
			if (right.length >= 2 && isPersonLikeShape(right)) return true;
			idx = name.indexOf(conj, idx + 1);
		}
	}
	return false;
}

export function isLikelyPersonName(raw: string): boolean {
	const name = normalizePersonName(raw);
	if (!name) return false;
	if (isKinshipName(name)) return true;
	if (isLikelyLatinPersonName(name)) return true;
	if (!/^[\u4e00-\u9fff]+$/.test(name)) return false;
	if (name.length < 2 || name.length > 6) return false;
	if (isGenericNonPerson(name)) return false;
	if (NON_REAL_PERSON_EXAMPLES[name] === true) return false;
	if (containsMergedPair(name)) return false;

	const stem = addressStemOf(name);
	if (stem !== null) {
		if (!stem || stem.length > 4) return false;
		if (ADDRESS_BAD_STEMS[stem] === true) return false;
		if (isGenericNonPerson(stem)) return false;
		// 避免把“和老同学”“给妈妈”这类介词/泛称组合当成称呼（保留“向老师”等单姓称呼）
		if (stem.length >= 2 && /^(?:我的|我家的|我家|我们|你们|他们|她们|这个|那个|这位|那位|一个|一位|一名|和|跟|与|及|给|对|向|为|替|帮|问|告诉|提醒|邀请|麻烦|打扰|感谢|谢谢|讨厌|恨|原谅|怪|骂|打|抱|亲|哄|逗|惹|送|接|等|找|约|见|请|叫|陪|带|把|被|让|我|你|他|她|的|了|着|过)/.test(stem)) return false;
		return true;
	}

	// 昵称与真实姓名都允许；普通词已在上面的词典/模式中排除，
	// 最终是否收录取决于下面的上下文互动证据。
	return true;
}

// 是否为稳定的称呼/昵称/亲属称谓（可在缺少强互动动词时接受现实生活描述）
function isAliasLikeName(name: string): boolean {
	if (isKinshipName(name)) return true;
	if (addressStemOf(name) !== null) return true;
	return isNicknameShape(name);
}

// ---- 非现实语境（书、影视、历史、梦境、游戏等） ----

const NON_REAL_BEFORE_RE = /(?:书里|书中|书上|书中的|书里的|小说里|小说中|小说里的|电影里|电影中|电影里的|电视剧里|电视剧中|剧里|剧中|戏里|动漫里|动漫中|漫画里|漫画中|游戏里|游戏中|历史中|历史上的|古代|古时候|梦里|梦中|梦到|梦见|梦见了?|幻想|想象中|故事里|故事中|文章里|文章中|新闻里|新闻中|报道里|视频里|视频中|节目里|综艺里|歌词里|诗里|课本里|课本中|论文里|网上|网络上|热搜上|截图里|图片里|画里|传说里|寓言里|角色|人物|饰演|扮演|cos|cosplay)(?:的|那个|这个|那位|这位)?\s*$/i;

const NON_REAL_AFTER_RE = /^\s*(?:这个角色|这个人物|这个历史人物|这个虚拟人物|这一角色|这个演员|的角色|这个人物形象|的书|的小说|的电影|电视剧|传|传记|评传|饰演|扮演)/;

const NON_REAL_AFTER_CLAUSE_RE = /^\s*(?:在|是)(?:书|小说|电影|电视剧|动漫|漫画|游戏|历史|古代|梦里|梦中|故事|文章|新闻|报道|视频|节目|剧中|戏里|网上|网络)(?:里|中|上|里面|中的|里的)?/;

const NON_REAL_NEAR_BEFORE_RE = /(?:梦到|梦见|梦里|梦中|想象|幻想|虚构|假设|如果|假如|穿越|书里|书中|小说里|小说中|电影里|电视剧里|动漫里|游戏里|历史上|历史课|历史书|历史中|古代|西汉|东汉|三国|唐朝|宋朝|明朝|清朝|秦朝|汉朝|隋朝|元朝|晋朝|春秋|战国|民国|皇帝|朝代|年间|公元|课本|教材|课文)/;

const NON_REAL_IDENTITY_BEFORE_RE = /(?:书里|书中|小说里|电影里|电视剧里|动漫里|游戏里|历史|古代|角色|人物|主人公|主角|配角)(?:里|中|上|的|一个|一位|有个|有个叫|里有个|里有一个)*\s*$/;

const KINSHIP_FICTIONAL_BEFORE_RE = /(?:书里|书中|书上|小说里|小说中|小说里的|电影里|电影中|电影里的|电视剧里|电视剧中|剧里|剧中|戏里|动漫里|动漫中|漫画里|漫画中|游戏里|游戏中|历史中|历史上的|古代|古时候|故事里|故事中|文章里|文章中|新闻里|新闻中|报道里|视频里|视频中|节目里|综艺里|课本里|课本中|论文里|网上|网络上|截图里|图片里|画里|传说里|寓言里|角色|人物|饰演|扮演|cos|cosplay)(?:的|那个|这个|那位|这位)?\s*$/i;
const KINSHIP_FICTIONAL_NEAR_RE = /(?:书里|书中|小说里|小说中|电影里|电视剧里|动漫里|游戏里|历史上|历史课|历史书|历史中|古代|西汉|东汉|三国|唐朝|宋朝|明朝|清朝|秦朝|汉朝|隋朝|元朝|晋朝|春秋|战国|民国|皇帝|朝代|年间|公元|课本|教材|课文)/;

function isNonRealMention(text: string, index: number, nameLength: number, kinship = false): boolean {
	const before = text.slice(Math.max(0, index - 28), index);
	const after = text.slice(index + nameLength, index + nameLength + 20);
	const beforeRe = kinship ? KINSHIP_FICTIONAL_BEFORE_RE : NON_REAL_BEFORE_RE;
	const afterClauseRe = kinship
		? /^\s*(?:在|是)(?:书|小说|电影|电视剧|动漫|漫画|游戏|历史|古代|故事|文章|新闻|报道|视频|节目|剧中|戏里|网上|网络)(?:里|中|上|里面|中的|里的)?/
		: NON_REAL_AFTER_CLAUSE_RE;

	// 书名号内部（如《王莽传》《三体》里的罗辑）
	const openTitle = text.lastIndexOf('《', index);
	const closeBefore = text.lastIndexOf('》', index);
	const closeAfter = text.indexOf('》', index + nameLength);
	const openAfter = text.indexOf('《', index + nameLength);
	if (openTitle !== -1 && openTitle > closeBefore && closeAfter !== -1 && (openAfter === -1 || closeAfter < openAfter)) {
		return true;
	}
	if (/》\s*(?:里|中|里面|中的|里的)(?:的|那个|这个|那位|这位)?\s*$/.test(before)) return true;

	if (beforeRe.test(before)) return true;
	if (/(?:在书里看到?|在书中看到?|在小说里看到?|在电影里看到?|在电视剧里看到?|在游戏里看到?|饰演|扮演)\s*$/.test(before)) return true;
	if (!kinship && /(?:梦到|梦见|梦见了?|在梦里见到?)\s*$/.test(before)) return true;
	if (NON_REAL_AFTER_RE.test(after)) return true;
	if (afterClauseRe.test(after)) return true;

	// 同一小句里出现“书里/梦里/历史上”等非现实前缀（遇到标点重新起算）
	const lastPause = Math.max(
		before.lastIndexOf('，'), before.lastIndexOf(','), before.lastIndexOf('。'), before.lastIndexOf('.'),
		before.lastIndexOf('！'), before.lastIndexOf('!'), before.lastIndexOf('？'), before.lastIndexOf('?'),
		before.lastIndexOf('；'), before.lastIndexOf(';'), before.lastIndexOf('、'), before.lastIndexOf('\n'),
	);
	const clauseBefore = before.slice(lastPause + 1).slice(-16);
	if ((kinship ? KINSHIP_FICTIONAL_NEAR_RE : NON_REAL_NEAR_BEFORE_RE).test(clauseBefore)) return true;
	if (NON_REAL_IDENTITY_BEFORE_RE.test(clauseBefore)) return true;
	return false;
}

// ---- 互动证据 ----

const ROLE_WORDS = '朋友|同事|同学|室友|舍友|邻居|闺蜜|兄弟|姐妹|发小|亲戚|男朋友|女朋友|男友|女友|老公|老婆|丈夫|妻子|老师|领导|老板|经理|前辈|学长|学姐|学弟|学妹|哥哥|姐姐|弟弟|妹妹|表姐|表哥|表弟|表妹|堂姐|堂哥|堂弟|堂妹|对象';

const ADVERB_WORDS = '今天|昨天|明天|刚才|刚刚|现在|最近|又|也|还|总是?|一直|突然|忽然|主动|已经|刚|曾经|曾|常常|经常|每次|上午|下午|晚上|早上|周末';

const CO_PARTICIPANT_PREFIX = '(?:和(?!平|气|谐|解|尚|睦|蔼|缓|好|面|着)|跟(?!头|着|前|随)|与|同(?!事|学|意|时|样|等|龄|乡|行|伴|盟|级|类|名|期|步|志|窗|桌|体|情|性|居)|及(?!时|格|早|至|其)|还有|带上?|拉着?|牵着?|抱着?|陪着?|约了?|找了?|见了?|请了?|叫(?!车|做|什|醒|声|苦|停|板)|给(?!予|出|力|以)|对(?!方|于|象|比|话|应|付|待|抗|手|错|了)|向(?!往|来|前|后|上|下|左|右|着|导|日|阳)|为(?!了|什么|啥|何|此|止|主|人|民|难|首|师|数)|替|帮(?!忙|助)|问(?!题|候|好|道|路|价)|告诉|提醒|邀请|麻烦|打扰|感谢|谢谢|讨厌|恨|原谅|怪|骂|打(?!算|开|车|电|扫|游|工|卡|字|印|包|听|扮|扰|招呼)|抱|亲|哄|逗|惹|送(?!给|到|出|走|来|去|别)|接(?!着|受|到|下|近|待|通|力|口|班|机)|等(?!待|于|候|级|同)|遇到|碰见|遇见|认识|追|拒绝|答应|同意|联系|照顾|安慰|鼓励|支持|拜访|看望|伺候|接待|把(?!握|手|关|持|控|戏|柄|舵|脉|玩|酒)|被(?!动|子|告|迫|捕|打|窝|褥|单|面))';

const CO_PARTICIPANT_HINT =
	'(?:一起|一块|聊|说|讲|谈|见|吃|喝|玩|去|看|逛|买|打|发|视频|电话|消息|微信|回家|回来|过来|出去|出差|旅行|旅游|开会|上班|下班|过|庆祝|散步|运动|跑步|购物|吐槽|抱怨|撒娇|吵架|冷战|约会|分手|复合|结婚|表白|求婚|拍照|合影|唱歌|上课|学习|工作|合作|商量|讨论|分享|推荐|介绍|帮忙|帮|陪|带|送|接|等|在|正在|汇报|报告|认识|相处|关系|约|见面|聊|玩)';

const CO_PARTICIPANT_BEFORE_RE = new RegExp(
	`${CO_PARTICIPANT_PREFIX}(?:了|着|过)?(?:我的|我家的|我家|这个|那个|这位|那位|一个|一位|一名|某个)?(?:(?:大学|高中|初中|小学|老|新|前|男|女|好|小)?(?:同学|朋友|同事|室友|舍友|邻居|闺蜜|兄弟|姐妹|发小|老师|领导|老板|经理|前辈|学长|学姐|学弟|学妹))?\\s*$`,
);

const CO_PARTICIPANT_AFTER_RE = new RegExp(`^(?:${ADVERB_WORDS})?${CO_PARTICIPANT_HINT}`);

const APPOSITION_BEFORE_RE = new RegExp(
	`(?:我的|我家的|我家|我身边(?:的)?|我|[她他]|有人|有个|有位|有一位|认识(?:了)?(?:一个|一位)?|新来(?:的)?|一个|一位)\\s*(?:${ROLE_WORDS})(?:叫|名叫|叫做|是|就是)?\\s*$`,
);

const IDENTITY_BEFORE_RE = /(?:^|[，。！？；、,.!?;\s])(?:她|他|有人|有个|有位|有一位|认识(?:了)?(?:一个|一位)?|新来的?|一个|一位)(?:叫|名叫|叫做)\s*$/;

const APPOSITION_AFTER_RE = new RegExp(`^(?:是|就是|叫|名叫)?(?:我的|我)?\\s*(?:${ROLE_WORDS})`);

const SUBJECT_AFTER_RE = new RegExp(
	`^(?:${ADVERB_WORDS})?(?:来|去)?(?:对我说|跟我说|给我|对我|向我|帮我|陪我|请我|带我|约我|找我|告诉我|问我|叫我|喊我|发消息|发微信|发短信|打电话|打视频|视频|语音|和我说|说|讲|问|回答|告诉|提醒|建议|劝|安慰|鼓励|夸|骂|怪|笑|生气|发火|道歉|答应|拒绝|同意|邀请|约|找|等|陪|送|接|抱|亲|牵|拍|喊|叫|聊|谈|商量|讨论|分享|推荐|介绍|表白|求婚|分手|复合|吵架|冷战|吐槽|抱怨|照顾|关心我|担心我|原谅|感谢|谢谢|喜欢我|爱我|想我|回复|点赞|评论|寄|买|带|做|煮|做饭|做好饭|开车|来接|来看我|来看|来找|过来|回去|回家|出差|旅行|旅游|上班|下班|上课|下课|教|辅导|帮忙|帮|联系|给我们|带我们|请我们|吃饭|喝酒|喝|玩|逛街|看电影|哭|撒娇|开玩笑|哄|陪我|帮我|来看我|接我|送我|请我|带我|叫我|约我|找我|告诉我|问我|对我说|跟我说|给我发|回复我|联系我)`,
);

const PAIR_AFTER_RE = /^(?:和|跟|与|同)[\u4e00-\u9fff]{2,4}?(?:一起|一块|吵架|冷战|分手|复合|结婚|约会|见面|聊天|商量|讨论|合作|吃饭|逛街|玩|去看|去|来)/;

const VOCATIVE_AFTER_RE = /^[，,！!：:]\s*(?:我|你|快|别|怎么|为什么|能不能|可不可以|帮|来|看|听|一起|要不|咱们|我们)/;

const SOFT_ALIAS_AFTER_RE = new RegExp(
	`^(?:${ADVERB_WORDS})?(?:很|挺|太|真|有点|特别|非常|没|不)?(?:来|到|走|忙|累|病|生病|住院|请假|上课|下课|开会|加班|回家|回来|离开|吃饭|喝酒|睡觉|笑|哭|生气|难过|伤心|开心|高兴|结婚|过生日|生日|搬家|出差|旅行|回来|走了|来了|好|很好|不错|人很|人好|人不错|在忙|在上班|在出差|在大学|在读书)`,
);

function isSingleKinshipOccurrence(text: string, index: number, name: string): boolean {
	if (name.length !== 1) return true;
	if (SINGLE_KINSHIP[name] !== true) return true;
	const prev = text[index - 1] ?? '';
	const next = text[index + 1] ?? '';
	if (prev === name || next === name) return false;
	if (prev && KINSHIP_TERMS[prev + name] === true) return false;
	if (next && KINSHIP_TERMS[name + next] === true) return false;
	// 单字亲属称谓只接受“我哥/咱妈/妈说”这类用法，避免把“代哥”拆成“哥”
	if (prev && /[\u4e00-\u9fff]/.test(prev) && !'我你他她它咱'.includes(prev)) return false;
	return true;
}

function hasEvidenceAt(text: string, index: number, name: string): boolean {
	if (isKinshipName(name)) return true;
	const before = text.slice(Math.max(0, index - 28), index);
	const after = text.slice(index + name.length, index + name.length + 28);

	if (CO_PARTICIPANT_BEFORE_RE.test(before) && CO_PARTICIPANT_AFTER_RE.test(after)) {
		// 除了“和/跟/给…”，后面还必须跟着互动动作，
		// 避免“喜欢林黛玉和贾宝玉”这种并列书单被当成现实互动。
		return true;
	}
	if (APPOSITION_BEFORE_RE.test(before)) return true;
	if (IDENTITY_BEFORE_RE.test(before)) return true;
	if (APPOSITION_AFTER_RE.test(after)) return true;
	if (SUBJECT_AFTER_RE.test(after)) return true;
	if (PAIR_AFTER_RE.test(after)) return true;
	if (isAliasLikeName(name) && SOFT_ALIAS_AFTER_RE.test(after)) return true;
	if (isAliasLikeName(name) && VOCATIVE_AFTER_RE.test(after)) return true;
	return false;
}

function findEvidenceIndex(text: string, name: string): number {
	let found = -1;
	let index = text.indexOf(name);
	const kinship = isKinshipName(name);
	while (index !== -1) {
		if (isSingleKinshipOccurrence(text, index, name) && !isNonRealMention(text, index, name.length, kinship)) {
			if (hasEvidenceAt(text, index, name)) {
				found = index;
				break;
			}
		}
		index = text.indexOf(name, index + 1);
	}
	return found;
}

export function hasInteractionEvidence(text: string, rawName: string): boolean {
	const name = normalizePersonName(rawName);
	if (!name || !text) return false;
	return findEvidenceIndex(text, name) >= 0;
}

export function findMentionContext(text: string, rawName: string, radius = 45): string {
	const name = normalizePersonName(rawName);
	if (!name || !text) return '';
	let index = findEvidenceIndex(text, name);
	if (index < 0) index = text.indexOf(name);
	if (index < 0) return '';
	const start = Math.max(0, index - radius);
	const end = Math.min(text.length, index + name.length + radius);
	return text.slice(start, end).replace(/\s+/g, ' ').trim();
}

// ---- 本地提取：从日记正文中只挑出有互动证据的人 ----

function cleanAddressWindow(window: string): string {
	const strippable = /^(?:今天|昨天|明天|前天|后天|刚才|刚刚|现在|早上|上午|中午|下午|晚上|周末|每天|那天|当时|后来|然后|于是|所以|但是|不过|因为|如果|还有|以及|我的|我家的|我家|你的|他家|她的|他的|这个|那个|这位|那位|一个|一位|一名|某个|有位|有个|叫|名叫|叫做|是|说|问|告诉|看到|看见|遇见|遇到|碰见|认识(?:了)?|找了?|约了?|请了?|见了?|陪|带着?|抱着?|拉着?|牵着?|和|跟|与|同|给|对|向|为|替|帮|把|被|让|我|你|他|她|我们|你们|他们|她们|的)+/;
	let s = window;
	for (let i = 0; i < 4; i += 1) {
		const next = s.replace(strippable, '');
		if (next === s) break;
		s = next;
	}
	return s;
}

function isPersonLikeShape(name: string): boolean {
	if (isKinshipName(name)) return true;
	if (addressStemOf(name) !== null) return true;
	if (isNicknameShape(name)) return true;
	if (startsWithSurname(name)) return true;
	if (COMPOUND_SURNAMES.some((s) => name.startsWith(s))) return true;
	return false;
}

const SUBJECT_LEADING_STRIP_RE = /^(?:今天|昨天|明天|前天|后天|刚才|刚刚|现在|最近|当时|那天|早上|上午|中午|下午|晚上|周末|每天|平时|又|也|还|就|都|已经|刚|一直|总是|突然|忽然|主动|然后|于是|所以|但是|不过|因为|如果|还有|以及|我的|我家的|我家|你的|他的|她的|这个|那个|这位|那位|一个|一位|一名|某个|有位|有个|我们|你们|他们|她们|我|你|他|她|它|咱|您|和|跟|与|同|及|给|对|向|为|替|帮|问|告诉|提醒|邀请|麻烦|打扰|感谢|谢谢|讨厌|恨|原谅|怪|骂|打|抱|亲|哄|逗|惹|送|接|等|找|约|见|请|叫|陪|带|把|被|让|到|认识(?:了)?|遇到|碰见|遇见|看到|看见|听了?|说了?|(?:大学|高中|初中|小学|老|新|前|男|女|好|小)?(?:同学|朋友|同事|室友|舍友|邻居|闺蜜|兄弟|姐妹|发小|老师|领导|老板|经理|前辈|学长|学姐|学弟|学妹))/;

const SUBJECT_TRAILING_STRIP_RE = /(?:今天|昨天|明天|刚才|刚刚|现在|最近|又|也|还|就|都|已经|刚|一直|总是|平时|经常|常常|一起|一块|帮忙|帮助|联系|告诉|说|讲|问|聊|谈|约|找|陪|带|送|接|等|见|吃|喝|玩|上班|下班|上课|下课|吃饭|喝酒|出去|出来|回来|起来|下来|上来|进去|过来|过去|来|去|的|了|着|过)$/;

function cleanSubjectWindow(raw: string): string {
	let s = raw;
	for (let i = 0; i < 8; i += 1) {
		const next = s.replace(SUBJECT_LEADING_STRIP_RE, '');
		if (next === s) break;
		s = next;
	}
	for (let i = 0; i < 4; i += 1) {
		const next = s.replace(SUBJECT_TRAILING_STRIP_RE, '');
		if (next === s || next.length < 2) break;
		s = next;
	}
	return s;
}

const PERSON_FOLLOW_HINT =
	'(?:告诉我|跟我说|对我说|说|问|告诉|聊|一起|一块|去|来|在|很|也|还|又|今天|昨天|明天|最近|早上|晚上|已经|刚|正在|忙|累|生气|开心|难过|笑|哭|走|回|上班|下班|上课|放学|吃饭|喝酒|帮|陪|带|送|接|等|找|约|的|是|有|把|被|和|跟|与|给|对|向|从|到|没|不|会|能|要|想|喜欢|爱|讨厌|结婚|生日|搬家|生病|住院|出差|旅行|旅游)';
const PERSON_NAME_CAPTURE = '([\\u4e00-\\u9fff]{1,4}?|阿[A-Za-z][A-Za-z\'.-]{1,15}|[A-Za-z][A-Za-z\'.-]{1,19})';

export function extractInteractionNames(text: string): string[] {
	if (!text) return [];
	const found = new Map<string, number>();

	const addCandidate = (raw: string, indexHint?: number): void => {
		const name = normalizePersonName(raw);
		if (!name) return;
		if (name.length < 2 && !isKinshipName(name)) return;
		if (!isLikelyPersonName(name)) return;
		if (!hasInteractionEvidence(text, name)) return;
		const idx = indexHint ?? text.indexOf(name);
		const prev = found.get(name);
		if (prev === undefined || (idx >= 0 && idx < prev)) found.set(name, idx >= 0 ? idx : 0);
	};

	// 1) 亲属称谓（长词优先，避免“妈妈”里再拆出“妈”）
	const kinshipSorted = Object.keys(KINSHIP_TERMS).sort((a, b) => b.length - a.length);
	const claimed: Array<[number, number]> = [];
	for (const term of kinshipSorted) {
		let idx = text.indexOf(term);
		while (idx !== -1) {
			const end = idx + term.length;
			const overlap = claimed.some(([s, e]) => idx < e && end > s);
			if (!overlap && isSingleKinshipOccurrence(text, idx, term) && !isNonRealMention(text, idx, term.length)) {
				claimed.push([idx, end]);
				addCandidate(term, idx);
			}
			idx = text.indexOf(term, idx + term.length);
		}
	}

	// 2) 称呼：XX哥/XX姐/XX总/XX老师…
	for (const suffix of ADDRESS_SUFFIXES) {
		let idx = text.indexOf(suffix);
		while (idx !== -1) {
			const afterChar = text[idx + suffix.length] ?? '';
			let valid = true;
			if (suffix.length === 1) {
				if (afterChar && /[\u4e00-\u9fff]/.test(afterChar)) {
					if (SINGLE_ADDRESS_BAD_NEXT[afterChar] === true || !SINGLE_ADDRESS_ALLOWED_NEXT.includes(afterChar)) {
						valid = false;
					}
				}
			}
			if (valid && idx > 0) {
				const windowMatch = text.slice(Math.max(0, idx - 4), idx).match(/([\u4e00-\u9fff]{1,4})$/);
				if (windowMatch) {
					const stem = cleanAddressWindow(windowMatch[1]!);
					if (stem && stem.length <= 3) {
						const full = stem + suffix;
						if (ADDRESS_BAD_STEMS[stem] !== true && isLikelyPersonName(full)) {
							addCandidate(full, idx - stem.length);
						}
					}
				}
			}
			idx = text.indexOf(suffix, idx + suffix.length);
		}
	}

	// 3) 共同参与：和/跟/与/找/约/见/陪/给/对/帮… + 人 + 互动动作
	const coParticipantPrefix = CO_PARTICIPANT_PREFIX;
	const coParticipantDet = '(?:我的|我家的|我家|这个|那个|这位|那位|一个|一位|一名|某个|名叫|叫做|叫)?';
	const coParticipantRole = '(?:(?:大学|高中|初中|小学|老|新|前|男|女|好|小)?(?:同学|朋友|同事|室友|舍友|邻居|闺蜜|兄弟|姐妹|发小|老师|领导|老板|经理|前辈|学长|学姐|学弟|学妹))?';
	const coParticipantHint = CO_PARTICIPANT_HINT;
	const coParticipantRe = new RegExp(
		`${coParticipantPrefix}(?:了|着|过)?\\s*${coParticipantDet}${coParticipantRole}${PERSON_NAME_CAPTURE}(?=${coParticipantHint}|[，。！？、；：,.!?;\\s]|$)`,
		'g',
	);
	for (const m of text.matchAll(coParticipantRe)) {
		if (m[1]) addCandidate(m[1], m.index ?? undefined);
	}

	// 3.5) 并列互动：小王和小张吵架了 / 大刘跟老王一起吃饭
	const pairRe = new RegExp(
		`([\\u4e00-\\u9fff]{2,4}?)(?:和|跟|与|同)([\\u4e00-\\u9fff]{2,4}?)(?=${coParticipantHint}|[，。！？、；：,.!?;\\s]|$)`,
		'g',
	);
	for (const m of text.matchAll(pairRe)) {
		if (m[1] && isPersonLikeShape(m[1])) addCandidate(m[1], m.index ?? undefined);
		if (m[2] && isPersonLikeShape(m[2])) addCandidate(m[2], (m.index ?? 0) + m[1]!.length + 1);
	}

	// 4) 主语 + 互动动作：小王说 / 王强给我发消息 / 代哥约我吃饭
	const subjectVerbRe =
		/(?:对我说|跟我说|给我|对我|向我|帮我|陪我|请我|带我|约我|找我|告诉我|问我|叫我|喊我|发消息|发微信|发短信|打电话|打视频|视频|语音|和我说|说|讲|问|回答|告诉|提醒|建议|劝|安慰|鼓励|夸|骂|怪|生气|发火|道歉|答应|拒绝|同意|邀请|约|找|等|陪|送|接|抱|亲|牵|拍|喊|叫|聊|谈|商量|讨论|分享|推荐|介绍|表白|求婚|分手|复合|吵架|冷战|吐槽|抱怨|照顾|关心|担心|原谅|感谢|谢谢|回复|点赞|评论|做饭|做好饭|出差|旅行|旅游|上班|下班|上课|下课|吃饭|喝酒|玩|逛街|看电影|哭|撒娇|开玩笑|哄|帮忙|帮|联系|教|辅导)/g;
	const subjectVerbMatches = [...text.matchAll(subjectVerbRe)];
	for (const m of subjectVerbMatches) {
		const end = m.index ?? 0;
		// “聊了聊/看了看”里的第二个动词不是新的主语动作
		if (end > 0 && /[了着过]/.test(text[end - 1] ?? '')) continue;
		const before = text.slice(Math.max(0, end - 16), end);
		const directed = /对我说|跟我说|给我|对我|向我|帮我|陪我|请我|带我|约我|找我|告诉我|问我|叫我|喊我|发消息|发微信|发短信|打电话/.test(m[0]);
		// 中文姓名/昵称：先剥掉句首的时间、代词、介词和泛称，避免把“给妈妈”“和老同学”当名字
		const runMatch = before.match(/([\u4e00-\u9fff]{1,8})$/);
		if (runMatch) {
			const run = runMatch[1]!;
			const runStart = end - run.length;
			const cleaned = cleanSubjectWindow(run);
			const tryCandidates = (source: string, sourceStart: number): boolean => {
				if (!source) return false;
				// 先看整段是否就是姓名/昵称（王小明不能被截成小明）
				if (source.length >= 2 && (isPersonLikeShape(source) || directed) && isLikelyPersonName(source) && hasInteractionEvidence(text, source)) {
					addCandidate(source, sourceStart);
					return true;
				}
				for (let len = Math.min(4, source.length); len >= 2; len -= 1) {
					const cand = source.slice(-len);
					if (isPersonLikeShape(cand) && isLikelyPersonName(cand) && hasInteractionEvidence(text, cand)) {
						addCandidate(cand, sourceStart + source.length - len);
						return true;
					}
				}
				return false;
			};
			const addedFromClean = tryCandidates(cleaned, runStart + run.length - cleaned.length);
			// 兜底：去掉前缀后仍未命中（如“我见到王强”），从原始窗口尾部截姓名
			if (!addedFromClean && cleaned !== run && cleaned.length > 0) {
				tryCandidates(run, runStart);
			}
		}
		// 英文名 / 阿May 这类中英混合昵称
		const mixedMatch = before.match(/(阿[A-Za-z][A-Za-z'.-]{1,15})$/);
		if (mixedMatch) {
			const cand = mixedMatch[1]!;
			if (isLikelyPersonName(cand) && hasInteractionEvidence(text, cand)) {
				addCandidate(cand, end - cand.length);
			}
		} else {
			const latinMatch = before.match(/([A-Za-z][A-Za-z'.-]{1,19})$/);
			if (latinMatch) {
				const cand = latinMatch[1]!;
				if (isLikelyPersonName(cand) && hasInteractionEvidence(text, cand)) {
					addCandidate(cand, end - cand.length);
				}
			}
		}
	}

	// 5) 介绍/所属关系：我的朋友王强 / 我的同事小王 / 她叫小美
	const appositionRe = new RegExp(
		`(?:我的|我家的|我家|我身边(?:的)?|我|[她他]|有人|有个|有位|有一位|认识(?:了)?(?:一个|一位)?|新来的?|一个|一位)\\s*(?:${ROLE_WORDS})(?:叫|名叫|叫做|是|就是)?\\s*${PERSON_NAME_CAPTURE}(?=${PERSON_FOLLOW_HINT}|[，。！？、；：,.!?;\\s]|$)`,
		'g',
	);
	for (const m of text.matchAll(appositionRe)) {
		if (m[1]) addCandidate(m[1], m.index ?? undefined);
	}
	const identityRe = new RegExp(
		`(?:她|他|有人|有个|有位|有一位|认识(?:了)?(?:一个|一位)?|新来的?|一个|一位)(?:叫|名叫|叫做)\\s*${PERSON_NAME_CAPTURE}(?=${PERSON_FOLLOW_HINT}|[，。！？、；：,.!?;\\s]|$)`,
		'g',
	);
	for (const m of text.matchAll(identityRe)) {
		if (m[1]) addCandidate(m[1], m.index ?? undefined);
	}

	// 6) 倒装：王强是我的朋友 / 小美是我的同事 / 我和王强是朋友
	const isRoleRe = new RegExp(`(?:是|就是)(?:我的|我)?\\s*(?:${ROLE_WORDS})`, 'g');
	for (const m of text.matchAll(isRoleRe)) {
		const end = m.index ?? 0;
		const before = text.slice(Math.max(0, end - 16), end);
		const runMatch = before.match(/([\u4e00-\u9fff]{1,8})$/);
		if (runMatch) {
			const run = runMatch[1]!;
			const runStart = end - run.length;
			const cleaned = cleanSubjectWindow(run);
			for (const [source, sourceStart] of [[cleaned, runStart + run.length - cleaned.length], [run, runStart]] as Array<[string, number]>) {
				if (!source) continue;
				if (isPersonLikeShape(source) && isLikelyPersonName(source) && hasInteractionEvidence(text, source)) {
					addCandidate(source, sourceStart);
					break;
				}
				let added = false;
				for (let len = Math.min(4, source.length); len >= 2; len -= 1) {
					const cand = source.slice(-len);
					if (isPersonLikeShape(cand) && isLikelyPersonName(cand) && hasInteractionEvidence(text, cand)) {
						addCandidate(cand, sourceStart + source.length - len);
						added = true;
						break;
					}
				}
				if (added) break;
			}
		}
		const mixedMatch = before.match(/(阿[A-Za-z][A-Za-z'.-]{1,15})$/);
		if (mixedMatch) {
			const cand = mixedMatch[1]!;
			if (isLikelyPersonName(cand) && hasInteractionEvidence(text, cand)) {
				addCandidate(cand, end - cand.length);
			}
		} else {
			const latinMatch = before.match(/([A-Za-z][A-Za-z'.-]{1,19})$/);
			if (latinMatch) {
				const cand = latinMatch[1]!;
				if (isLikelyPersonName(cand) && hasInteractionEvidence(text, cand)) {
					addCandidate(cand, end - cand.length);
				}
			}
		}
	}

	// 7) 叠字/小X/老X/阿X 昵称：只接受现实语境里带互动或近况描写的称呼
	const nicknameFollowRe = new RegExp(`^(?:${PERSON_FOLLOW_HINT}|[，。！？、；：,.!?;\\s]|$)`);
	let runOffset = 0;
	for (const run of text.match(/[\u4e00-\u9fff]+/g) || []) {
		const runStart = text.indexOf(run, runOffset);
		if (runStart >= 0) runOffset = runStart + run.length;
		for (let i = 0; i + 1 < run.length; i += 1) {
			const ch = run[i]!;
			const two = run.slice(i, i + 2);
			if (!(ch === run[i + 1] || '小老阿'.includes(ch))) continue;
			if (!nicknameFollowRe.test(run.slice(i + 2))) continue;
			// “王小明”里的“小明”不是独立昵称
			if (i > 0) {
				const combined = run[i - 1]! + two;
				if (startsWithSurname(combined) && isLikelyPersonName(combined)) continue;
			}
			addCandidate(two, (runStart >= 0 ? runStart : 0) + i);
		}
	}

	return [...found.entries()]
		.sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0], 'zh'))
		.slice(0, 40)
		.map(([name]) => name);
}

// ---- 历史数据与 AI 返回的校验/清理 ----

function collectProtectedNames(corrections: CorrectionRecord[] | undefined, candidateNames: string[]): Set<string> {
	const protectedNames = new Set<string>();
	if (!corrections || corrections.length === 0) return protectedNames;
	const relationWords = `${ROLE_WORDS}|亲戚|家人|婆婆|公公|岳父|岳母|丈母娘|老丈人|亲家|继母|继父|养母|养父|干妈|干爸|干爹`;
	const affirmationCache = new Map<string, RegExp>();
	for (const correction of corrections) {
		const text = (correction?.userCorrection || '').trim();
		if (!text) continue;
		for (const name of candidateNames) {
			if (!name || text.indexOf(name) === -1) continue;
			let re = affirmationCache.get(name);
			if (!re) {
				const esc = escapeRegExp(name);
				re = new RegExp(
					`(?:${esc}(?:确实|真的|其实)?(?:是|就是)(?:我的|我|我现实中的?|现实中的?|真实的?)?(?:${relationWords})|` +
					`${esc}(?:是我现实中认识的|是我认识的人|是现实中的|确实存在)|` +
					`(?:(?:我的|我现实中的?|现实中的?|真实的?)?(?:${relationWords})(?:就是|是|叫|名叫)?${esc}))`,
				);
				affirmationCache.set(name, re);
			}
			if (re.test(text)) protectedNames.add(name);
		}
	}
	return protectedNames;
}

const sanitizedMaps = new WeakSet<Record<string, PersonProfile>>();
const displayCache = new WeakMap<Record<string, PersonProfile>, {
	entries: DiaryEntry[];
	entriesLength: number;
	corrections: CorrectionRecord[] | undefined;
	identityStamp: string;
	cleaned: Record<string, PersonProfile>;
}>();

/** 本地人物档案里人类确认/创建的人物，不能被旧的正文正则清理规则误删 */
function collectIdentityProtectedNames(data: PluginData): Set<string> {
	const out = new Set<string>();
	const identity = data.identity;
	if (!identity || typeof identity !== 'object' || !identity.people) return out;
	for (const person of Object.values(identity.people)) {
		if (!person || typeof person !== 'object') continue;
		const name = normalizePersonName(person.name);
		if (!name) continue;
		const hasHumanAnchor = person.origin === 'user'
			|| (Array.isArray(person.aliases) && person.aliases.length > 0)
			|| (Array.isArray(person.events) && person.events.some((e) => e && typeof e === 'object' && e.source === 'user'));
		if (hasHumanAnchor) {
			out.add(name);
			for (const alias of Array.isArray(person.aliases) ? person.aliases : []) {
				const aliasName = normalizePersonName(alias?.name);
				if (aliasName) out.add(aliasName);
			}
		}
	}
	return out;
}

export function sanitizePeopleMap(
	people: Record<string, PersonProfile> | undefined,
	entries: DiaryEntry[],
	corrections?: CorrectionRecord[],
	confirmedNames?: Iterable<string>,
): Record<string, PersonProfile> {
	const result: Record<string, PersonProfile> = {};
	if (!people) return result;

	const candidateKeys = Object.keys(people);
	const protectedNames = collectProtectedNames(
		corrections,
		[...new Set(candidateKeys.map((key) => normalizePersonName(people[key]?.name || key)))],
	);
	if (confirmedNames) {
		for (const raw of confirmedNames) {
			const name = normalizePersonName(raw);
			if (name) protectedNames.add(name);
		}
	}
	const hasEntries = Array.isArray(entries) && entries.length > 0;

	for (const key of candidateKeys) {
		const person = people[key];
		if (!person) continue;
		const name = normalizePersonName(person.name || key);
		if (!name || !isLikelyPersonName(name)) continue;
		if (name.length < 2 && !isKinshipName(name)) continue;

		// 有日记正文时，必须在至少一篇日记里找到真实互动证据（手动纠正确认的除外）
		if (hasEntries && !protectedNames.has(name)) {
			const hasEvidence = entries.some((entry) => hasInteractionEvidence(entry.content || '', name));
			if (!hasEvidence) continue;
		}

		const mentions = Array.isArray(person.mentions)
			? person.mentions
				.filter((m) => m && typeof m === 'object')
				.map((m) => ({ ...m }))
			: [];
		const profile: PersonProfile = {
			...person,
			name,
			firstMention: person.firstMention || mentions[0]?.date || '',
			lastMention: person.lastMention || mentions[mentions.length - 1]?.date || '',
			totalMentions: typeof person.totalMentions === 'number' ? person.totalMentions : mentions.length,
			weeklyFrequency: Array.isArray(person.weeklyFrequency) ? person.weeklyFrequency.map((w) => ({ ...w })) : [],
			mentions,
		};

		const existing = result[name];
		if (!existing) {
			result[name] = profile;
		} else {
			// 归一化后重名：保留更完整的资料
			const mergedMentions = [...existing.mentions];
			const seenDates = new Set(mergedMentions.map((m) => m.date));
			for (const m of profile.mentions) {
				if (!seenDates.has(m.date)) {
					seenDates.add(m.date);
					mergedMentions.push(m);
				}
			}
			result[name] = {
				...existing,
				...profile,
				firstMention: existing.firstMention && profile.firstMention
					? (existing.firstMention < profile.firstMention ? existing.firstMention : profile.firstMention)
					: (existing.firstMention || profile.firstMention),
				lastMention: existing.lastMention && profile.lastMention
					? (existing.lastMention > profile.lastMention ? existing.lastMention : profile.lastMention)
					: (existing.lastMention || profile.lastMention),
				totalMentions: Math.max(existing.totalMentions, profile.totalMentions, mergedMentions.length),
				mentions: mergedMentions,
			};
		}
	}
	sanitizedMaps.add(result);
	return result;
}

/**
 * 给关系图、对话等消费端使用的人物表。
 * 正常路径下数据在加载/分析时已经清理；如果外部直接塞进旧缓存，
 * 这里会按正文证据兜底清理并按 people 对象缓存，避免每次重绘重复扫描。
 */
export function getDisplayablePeopleMap(data: PluginData): Record<string, PersonProfile> {
	const raw = data?.relationshipMap?.people;
	if (!raw) return {};
	if (sanitizedMaps.has(raw)) return raw;
	const entries = Array.isArray(data.entries) ? data.entries : [];
	const identity = data.identity;
	const identityStamp = `${identity?.lastUpdated || ''}|${identity?.cases?.length || 0}|${Object.keys(identity?.people || {}).length}`;
	const cached = displayCache.get(raw);
	if (
		cached
		&& cached.entries === entries
		&& cached.entriesLength === entries.length
		&& cached.corrections === data.corrections
		&& cached.identityStamp === identityStamp
	) {
		return cached.cleaned;
	}
	const cleaned = sanitizePeopleMap(raw, entries, data.corrections, collectIdentityProtectedNames(data));
	displayCache.set(raw, { entries, entriesLength: entries.length, corrections: data.corrections, identityStamp, cleaned });
	return cleaned;
}

export function getDisplayablePeople(data: PluginData): PersonProfile[] {
	return Object.values(getDisplayablePeopleMap(data));
}

export function sanitizePluginData(data: PluginData, confirmedNames?: Iterable<string>): PluginData {
	if (!data || !data.relationshipMap) return data;
	const rawPeople = data.relationshipMap.people || {};
	const entries = Array.isArray(data.entries) ? data.entries : [];
	const cleaned = sanitizePeopleMap(rawPeople, entries, data.corrections, confirmedNames);
	const removedNames = new Set(
		Object.keys(rawPeople).filter((key) => {
			const person = rawPeople[key];
			const name = normalizePersonName(person?.name || key);
			return !cleaned[name];
		}),
	);

	let insightQuestions = data.insightQuestions;
	if (removedNames.size > 0 && Array.isArray(insightQuestions)) {
		insightQuestions = insightQuestions.filter((q) => {
			if (!q || q.relatedDimension !== 'relationship') return true;
			// 用户已经回应/补充过的问题不动，保护手动纠正
			if (q.acknowledged || q.userNote) return true;
			for (const name of removedNames) {
				if (name.length < 2) continue;
				if (q.pattern === `${name}的提及频率下降`) return false;
				if ((q.question || '').includes(name)) return false;
			}
			return true;
		});
	}

	return {
		...data,
		relationshipMap: {
			people: cleaned,
			lastUpdated: data.relationshipMap.lastUpdated || '',
		},
		insightQuestions: insightQuestions || [],
	};
}

// ---- 由日记正文生成可靠的提及记录与频率 ----

function weekLabelOf(dateStr: string): string {
	const d = new Date(dateStr);
	if (isNaN(d.getTime())) return '1970-W01';
	const startOfYear = new Date(d.getFullYear(), 0, 1);
	const weekNum = Math.ceil(
		((d.getTime() - startOfYear.getTime()) / 86400000 + startOfYear.getDay() + 1) / 7,
	);
	return `${d.getFullYear()}-W${String(weekNum).padStart(2, '0')}`;
}

export function extractEntryMentions(
	entry: DiaryEntry,
	name: string,
	emotionAtTime?: EmotionCategory,
): { date: string; context: string; emotionAtTime: EmotionCategory } | null {
	if (!entry.content || !hasInteractionEvidence(entry.content, name)) return null;
	const date = (entry.date || '').slice(0, 10);
	const context = findMentionContext(entry.content, name);
	let tone: EmotionCategory = emotionAtTime || 'calm';
	if (!emotionAtTime) {
		const contextEmotions = (entry.emotionWords || []).filter((ew) => context.includes(ew.word));
		if (contextEmotions.length > 0) {
			tone = [...contextEmotions].sort((a, b) => b.confidence - a.confidence)[0]!.category;
		} else if (entry.emotionWords?.length) {
			tone = entry.emotionWords[0]!.category;
		}
	}
	return { date, context, emotionAtTime: tone };
}

export function collectEvidenceMentions(entries: DiaryEntry[], name: string): PersonMention[] {
	const out: PersonMention[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		const mention = extractEntryMentions(entry, name);
		if (!mention) continue;
		const key = `${mention.date}|${mention.context}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(mention);
	}
	return out.sort((a, b) => a.date.localeCompare(b.date));
}

export function computeWeeklyFrequency(name: string, entries: DiaryEntry[]): FrequencyRecord[] {
	const weekMap = new Map<string, number>();
	for (const entry of entries) {
		if (!hasInteractionEvidence(entry.content || '', name)) continue;
		const week = weekLabelOf(entry.date);
		weekMap.set(week, (weekMap.get(week) || 0) + 1);
	}
	return [...weekMap.entries()]
		.map(([week, count]) => ({ week, count }))
		.sort((a, b) => a.week.localeCompare(b.week));
}
