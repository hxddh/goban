const std = @import("std");
const builtin = @import("builtin");
const runner = @import("runner");
const native_sdk = @import("native_sdk");

pub const panic = std.debug.FullPanic(native_sdk.debug.capturePanic);

/// v3.2.1:开发服务器的源只在 Debug 构建里放行。此前它也在正式包的白名单里,而白名单
/// 同时决定谁能调下面的文件读写 —— 本机任何占着 5173 端口的页面,只要被导航到,就能用。
const allowed_origins = if (builtin.mode == .Debug)
    [_][]const u8{ "zero://app", "zero://inline", "http://127.0.0.1:5173" }
else
    [_][]const u8{ "zero://app", "zero://inline" };

/// 单个文件的上限。桥的请求 / 回应各 1 MB,base64 再胀 4/3,640 KB 留足余量。
/// 超过时明说「太大」(FileTooLarge),不再像 v3.2.0 那样读满 256 KB 就悄悄截断。
const max_file_bytes: usize = 640 * 1024;

/// v3.2.1:网页只能读写**用户亲手选过**的文件 —— 打开 / 保存对话框返回的、拖进窗口的。
/// 此前 goban.readTextFile / writeTextFile 接受网页给的任何绝对路径。
/// v3.3:读、写分两本账。打开 / 拖入只给读,保存对话框只给写 —— 用户拖进来或打开的
/// 棋谱,网页再怎么调也覆盖不了;此前一本账两用,打开过的文件就能被原地改写。
const max_granted = 16;
const max_path = 4096;

/// 最近登记的 max_granted 条路径,满了挤掉最老的。
const GrantRing = struct {
    paths: [max_granted][max_path]u8 = undefined,
    lens: [max_granted]usize = [_]usize{0} ** max_granted,
    next: usize = 0,

    fn grant(self: *@This(), path: []const u8) void {
        if (path.len == 0 or path.len > max_path) return;
        if (self.has(path)) return;
        const slot = self.next % max_granted;
        @memcpy(self.paths[slot][0..path.len], path);
        self.lens[slot] = path.len;
        self.next += 1;
    }

    fn has(self: *const @This(), path: []const u8) bool {
        for (0..max_granted) |i| {
            const n = self.lens[i];
            if (n == path.len and n > 0 and std.mem.eql(u8, self.paths[i][0..n], path)) return true;
        }
        return false;
    }
};

/// v3.3:临时文件名后缀 `.goban-tmp-` + 16 位十六进制。和目标同目录,rename 才是原子的。
const tmp_infix = ".goban-tmp-";
const tmp_suffix_len = tmp_infix.len + 16;

// Empty custom menus → host default bar (View → Full Screen, Window → Zoom).
// Game actions: chrome / sidebar / in-page shortcuts.

const App = struct {
    env_map: *std.process.Environ.Map,
    io: std.Io,
    /// 第一个事件(lifecycle.start)到来时记下;窗口拖动 / 标题栏几何要用它的平台服务。
    runtime: ?*native_sdk.Runtime = null,
    handlers: [7]native_sdk.BridgeHandler = undefined,
    policies: [7]native_sdk.BridgeCommandPolicy = undefined,
    /// 打开对话框 / 拖入 → 只读
    read_grants: GrantRing = .{},
    /// 保存对话框 → 只写
    write_grants: GrantRing = .{},

    fn app(self: *@This()) native_sdk.App {
        return .{
            .context = self,
            .name = "goban",
            .source = native_sdk.frontend.productionSource(.{ .dist = "frontend/dist" }),
            .source_fn = source,
            .event_fn = onEvent,
        };
    }

    fn source(context: *anyopaque) anyerror!native_sdk.WebViewSource {
        const self: *@This() = @ptrCast(@alignCast(context));
        return native_sdk.frontend.sourceFromEnv(self.env_map, .{
            .dist = "frontend/dist",
            .entry = "index.html",
        });
    }

    fn bridge(self: *@This()) native_sdk.BridgeDispatcher {
        self.handlers[0] = .{
            .name = "goban.writeTextFile",
            .context = self,
            .invoke_fn = writeTextFile,
        };
        self.handlers[1] = .{
            .name = "goban.readTextFile",
            .context = self,
            .invoke_fn = readTextFile,
        };
        self.handlers[2] = .{
            .name = "goban.windowDrag",
            .context = self,
            .invoke_fn = windowDrag,
        };
        self.handlers[3] = .{
            .name = "goban.windowChrome",
            .context = self,
            .invoke_fn = windowChrome,
        };
        self.handlers[4] = .{
            .name = "goban.openDialog",
            .context = self,
            .invoke_fn = openDialog,
        };
        self.handlers[5] = .{
            .name = "goban.saveDialog",
            .context = self,
            .invoke_fn = saveDialog,
        };
        self.handlers[6] = .{
            .name = "goban.windowColorScheme",
            .context = self,
            .invoke_fn = windowColorScheme,
        };
        for (self.handlers, 0..) |handler, i| {
            self.policies[i] = .{ .name = handler.name, .origins = &allowed_origins };
        }
        return .{
            .policy = .{
                .enabled = true,
                .commands = self.policies[0..],
            },
            .registry = .{ .handlers = self.handlers[0..] },
        };
    }
};

fn onEvent(context: *anyopaque, runtime: *native_sdk.Runtime, event: native_sdk.Event) anyerror!void {
    const self: *App = @ptrCast(@alignCast(context));
    self.runtime = runtime;
    switch (event) {
        // 拖进窗口的文件是用户亲手给的:登记下来,网页随后的 readTextFile 才放行。
        // v3.3:只给读 —— 拖进来的棋谱不能被网页改写。
        .files_dropped => |drop| {
            for (drop.paths) |path| self.read_grants.grant(path);
        },
        .command => |cmd| {
            var buf: [256]u8 = undefined;
            const detail = std.fmt.bufPrint(
                &buf,
                "{{\"id\":\"{s}\",\"command\":\"{s}\",\"key\":\"\",\"windowId\":{d},\"modifiers\":{{\"primary\":false,\"command\":false,\"control\":false,\"option\":false,\"shift\":false}}}}",
                .{ cmd.name, cmd.name, if (cmd.window_id == 0) @as(u64, 1) else cmd.window_id },
            ) catch return;
            const wid: native_sdk.WindowId = if (cmd.window_id == 0) 1 else cmd.window_id;
            runtime.emitWindowEvent(wid, "shortcut", detail) catch {};
        },
        else => {},
    }
}

fn jsonStringField(payload: []const u8, key: []const u8) ?[]const u8 {
    var key_buf: [96]u8 = undefined;
    if (key.len + 2 > key_buf.len) return null;
    const needle = std.fmt.bufPrint(&key_buf, "\"{s}\"", .{key}) catch return null;
    const at = std.mem.indexOf(u8, payload, needle) orelse return null;
    var i = at + needle.len;
    while (i < payload.len and (payload[i] == ' ' or payload[i] == '\t' or payload[i] == '\n' or payload[i] == '\r' or payload[i] == ':')) : (i += 1) {}
    if (i >= payload.len or payload[i] != '"') return null;
    i += 1;
    const start = i;
    while (i < payload.len) : (i += 1) {
        if (payload[i] == '\\') {
            i += 1;
            continue;
        }
        if (payload[i] == '"') return payload[start..i];
    }
    return null;
}

/// Decode a JSON string slice (contents between quotes) into `out`.
/// Handles \\ \" \/ \n \r \t — enough for file paths from the bridge.
fn jsonUnescape(raw: []const u8, out: []u8) ?[]const u8 {
    var wi: usize = 0;
    var i: usize = 0;
    while (i < raw.len) : (i += 1) {
        if (wi >= out.len) return null;
        if (raw[i] != '\\') {
            out[wi] = raw[i];
            wi += 1;
            continue;
        }
        i += 1;
        if (i >= raw.len) return null;
        const c: u8 = switch (raw[i]) {
            '"', '\\', '/' => raw[i],
            'n' => '\n',
            'r' => '\r',
            't' => '\t',
            else => return null,
        };
        out[wi] = c;
        wi += 1;
    }
    return out[0..wi];
}

/// v3.3:写空内容也放行(b64 为空 → 写一个空文件)。JS 目前从不写空,但「空」是合法内容,
/// 没理由让它和格式错误同报 InvalidRequest。
fn writeTextFile(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    const path_raw = jsonStringField(invocation.request.payload, "path") orelse return error.InvalidRequest;
    const b64 = jsonStringField(invocation.request.payload, "b64") orelse return error.InvalidRequest;
    // Paths need JSON unescape (Windows `C:\…` arrives as `C:\\…`); base64 is
    // ASCII without escapes under JSON.stringify, so the raw slice is fine.
    var path_buf: [max_path]u8 = undefined;
    const path = jsonUnescape(path_raw, &path_buf) orelse return error.InvalidRequest;
    if (path.len == 0) return error.InvalidRequest;
    if (!self.write_grants.has(path)) return error.PathNotGranted;

    const dec = std.base64.standard.Decoder;
    const dec_len = if (b64.len == 0) 0 else dec.calcSizeForSlice(b64) catch return error.InvalidRequest;
    if (dec_len > max_file_bytes) return error.FileTooLarge;
    const decoded = std.heap.page_allocator.alloc(u8, dec_len) catch return error.HandlerFailed;
    defer std.heap.page_allocator.free(decoded);
    if (b64.len > 0) dec.decode(decoded, b64) catch return error.InvalidRequest;

    atomicWrite(self.io, path, decoded) catch return error.HandlerFailed;
    return std.fmt.bufPrint(output, "true", .{}) catch "true";
}

/// `<path>.goban-tmp-<16 hex>`:同目录,rename 才不跨卷。
fn tmpPathFor(path: []const u8, rand: u64, out: []u8) ?[]const u8 {
    return std.fmt.bufPrint(out, "{s}" ++ tmp_infix ++ "{x:0>16}", .{ path, rand }) catch null;
}

/// v3.3:先写同目录的临时文件、落盘、关闭,再 rename 盖过目标。中途任何一步失败都删掉
/// 临时文件,目标原样不动 —— 写到一半(磁盘满、被杀)不会把旧棋谱变成半截。
/// 用 Dir.rename(cwd, …) 而不是 renameAbsolute:后者对非绝对路径是 assert,ReleaseSafe 下会 panic。
/// 代价:覆盖已有文件时,新文件用默认权限,不继承旧文件的 mode。
fn atomicWrite(io: std.Io, path: []const u8, data: []const u8) !void {
    var tmp_buf: [max_path + tmp_suffix_len]u8 = undefined;
    var file: std.Io.File = undefined;
    var tmp: []const u8 = undefined;
    var attempt: usize = 0;
    while (true) : (attempt += 1) {
        var rand_bytes: [8]u8 = undefined;
        io.random(&rand_bytes);
        tmp = tmpPathFor(path, std.mem.readInt(u64, &rand_bytes, .little), &tmp_buf) orelse return error.NameTooLong;
        // exclusive:撞名就换一个,绝不截断别人的文件
        file = std.Io.Dir.createFileAbsolute(io, tmp, .{ .exclusive = true }) catch |err| switch (err) {
            error.PathAlreadyExists => if (attempt < 4) continue else return err,
            else => return err,
        };
        break;
    }
    var closed = false;
    errdefer {
        if (!closed) file.close(io);
        std.Io.Dir.deleteFileAbsolute(io, tmp) catch {};
    }
    try file.writeStreamingAll(io, data);
    try file.sync(io);
    file.close(io);
    closed = true;
    try std.Io.Dir.cwd().rename(tmp, std.Io.Dir.cwd(), path, io);
}

/// v3.3:空文件读成空串(JSON `""`),不再报 InvalidRequest —— 空就是空,不是请求有错。
fn readTextFile(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    const path_raw = jsonStringField(invocation.request.payload, "path") orelse return error.InvalidRequest;
    var path_buf: [max_path]u8 = undefined;
    const path = jsonUnescape(path_raw, &path_buf) orelse return error.InvalidRequest;
    if (path.len == 0) return error.InvalidRequest;
    if (!self.read_grants.has(path)) return error.PathNotGranted;

    var file = std.Io.Dir.openFileAbsolute(self.io, path, .{}) catch return error.HandlerFailed;
    defer file.close(self.io);

    // 多读一个字节:读满了就是超长,明说,不截断
    const raw = std.heap.page_allocator.alloc(u8, max_file_bytes + 1) catch return error.HandlerFailed;
    defer std.heap.page_allocator.free(raw);
    const n = file.readPositionalAll(self.io, raw, 0) catch return error.HandlerFailed;
    if (n > max_file_bytes) return error.FileTooLarge;

    const enc = std.base64.standard.Encoder;
    const encoded = std.heap.page_allocator.alloc(u8, enc.calcSize(n)) catch return error.HandlerFailed;
    defer std.heap.page_allocator.free(encoded);
    _ = enc.encode(encoded, raw[0..n]);

    // JSON string result(写不下时 writeJsonStringValue 回空切片 —— 当作失败,不回半截;
    // 空文件编码后是 `""`,两个字节,不会和失败混淆)
    const out = native_sdk.bridge.writeJsonStringValue(output, encoded);
    if (out.len == 0) return error.FileTooLarge;
    return out;
}

/// 打开对话框(单选)。选中的路径登记为可读(v3.3:只读,不可写);取消回 null。
fn openDialog(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    const runtime = self.runtime orelse return error.HandlerFailed;
    var title_buf: [512]u8 = undefined;
    const title = if (jsonStringField(invocation.request.payload, "title")) |raw| (jsonUnescape(raw, &title_buf) orelse "") else "";
    var paths_buf: [max_path * 2]u8 = undefined;
    const result = try runtime.showOpenDialog(.{ .title = title, .allow_multiple = false }, &paths_buf);
    if (result.count == 0 or result.paths.len == 0) return std.fmt.bufPrint(output, "null", .{});
    const first = if (std.mem.indexOfScalar(u8, result.paths, '\n')) |nl| result.paths[0..nl] else result.paths;
    self.read_grants.grant(first);
    return native_sdk.bridge.writeJsonStringValue(output, first);
}

/// 保存对话框。选中的路径登记为可写(v3.3:只写,不可读);取消回 null。
fn saveDialog(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    const runtime = self.runtime orelse return error.HandlerFailed;
    var title_buf: [512]u8 = undefined;
    var name_buf: [512]u8 = undefined;
    const payload = invocation.request.payload;
    const title = if (jsonStringField(payload, "title")) |raw| (jsonUnescape(raw, &title_buf) orelse "") else "";
    const name = if (jsonStringField(payload, "defaultName")) |raw| (jsonUnescape(raw, &name_buf) orelse "") else "";
    var path_buf: [max_path]u8 = undefined;
    const chosen = try runtime.showSaveDialog(.{ .title = title, .default_name = name }, &path_buf);
    const path = chosen orelse return std.fmt.bufPrint(output, "null", .{});
    if (path.len == 0) return std.fmt.bufPrint(output, "null", .{});
    self.write_grants.grant(path);
    return native_sdk.bridge.writeJsonStringValue(output, path);
}

/// 隐藏标题栏(macOS hidden_inset_tall)下,前端顶栏的空白处就是标题栏:mousedown 时
/// 网页调这里,平台拿当前这次按下交给 performWindowDragWithEvent —— 真移动了才拖,
/// 双击照系统偏好缩放。标准标题栏的窗口与 Windows 上调了也只是什么都不做。
fn windowDrag(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    const runtime = self.runtime orelse return error.HandlerFailed;
    runtime.options.platform.services.startWindowDrag(invocation.source.window_id) catch {};
    return std.fmt.bufPrint(output, "true", .{}) catch "true";
}

/// 红绿灯与标题栏带在内容上压了多少:顶栏据此加高、左边让位。标准标题栏、全屏、
/// Windows 一律回 0,网页就按原样排。
fn windowChrome(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    const runtime = self.runtime orelse return std.fmt.bufPrint(output, "{{\"top\":0,\"left\":0,\"right\":0}}", .{});
    const chrome = runtime.options.platform.services.windowChrome(invocation.source.window_id);
    return std.fmt.bufPrint(output, "{{\"top\":{d},\"left\":{d},\"right\":{d},\"buttonsY\":{d},\"buttonsH\":{d}}}", .{
        chrome.insets.top,
        chrome.insets.left,
        chrome.insets.right,
        chrome.buttons.y,
        chrome.buttons.height,
    });
}

/// v3.3:夜盘时让标题栏 / 红绿灯一带跟着变暗。payload `{"scheme":"dark"|"light"|"system"}`,
/// 只作用于发起调用的窗口。SDK 0.11.1 起 PlatformServices 才有 setWindowColorScheme;
/// 旧 SDK 编译期就跳过,Windows / 不支持的平台运行期出错一律吞掉 —— 都回 true,网页不必分辨。
fn windowColorScheme(context: *anyopaque, invocation: native_sdk.bridge.Invocation, output: []u8) anyerror![]const u8 {
    const self: *App = @ptrCast(@alignCast(context));
    const raw = jsonStringField(invocation.request.payload, "scheme") orelse return error.InvalidRequest;
    if (!isColorSchemeName(raw)) return error.InvalidRequest;
    const runtime = self.runtime orelse return std.fmt.bufPrint(output, "true", .{}) catch "true";
    const Services = @TypeOf(runtime.options.platform.services);
    if (comptime @hasDecl(Services, "setWindowColorScheme")) {
        // 枚举类型从函数签名里取,不依赖 native_sdk.platform 的导出名
        const Scheme = @typeInfo(@TypeOf(Services.setWindowColorScheme)).@"fn".params[2].type.?;
        if (std.meta.stringToEnum(Scheme, raw)) |scheme| {
            runtime.options.platform.services.setWindowColorScheme(invocation.source.window_id, scheme) catch {};
        }
    }
    return std.fmt.bufPrint(output, "true", .{}) catch "true";
}

fn isColorSchemeName(raw: []const u8) bool {
    return std.mem.eql(u8, raw, "dark") or std.mem.eql(u8, raw, "light") or std.mem.eql(u8, raw, "system");
}

pub fn main(init: std.process.Init) !void {
    var app_state = App{ .env_map = init.environ_map, .io = init.io };
    try runner.runWithOptions(app_state.app(), .{
        .app_name = "五子棋",
        .window_title = "五子棋",
        .bundle_id = "dev.hxddh.goban",
        .icon_path = "assets/icon.png",
        .js_window_api = true,
        .bridge = app_state.bridge(),
        .menus = &.{},
        .security = .{
            .navigation = .{ .allowed_origins = &allowed_origins },
        },
    }, init);
}

test "production source uses frontend assets" {
    const source = native_sdk.frontend.productionSource(.{ .dist = "frontend/dist" });
    try std.testing.expectEqual(native_sdk.WebViewSourceKind.assets, source.kind);
    try std.testing.expectEqualStrings("frontend/dist", source.asset_options.?.root_path);
}

test "jsonUnescape windows path" {
    var buf: [64]u8 = undefined;
    // JSON payload slice for "C:\\Users\\x" (two backslash chars per separator)
    const raw = "C:\\\\Users\\\\x";
    const got = jsonUnescape(raw, &buf) orelse return error.TestUnexpectedResult;
    try std.testing.expectEqualStrings("C:\\Users\\x", got);
}

test "jsonUnescape plain path unchanged" {
    var buf: [64]u8 = undefined;
    const got = jsonUnescape("/tmp/goban.sgf", &buf) orelse return error.TestUnexpectedResult;
    try std.testing.expectEqualStrings("/tmp/goban.sgf", got);
}

test "granted paths: only what was granted, ring keeps the latest" {
    var ring = GrantRing{};
    try std.testing.expect(!ring.has("/tmp/a.sgf"));
    ring.grant("/tmp/a.sgf");
    try std.testing.expect(ring.has("/tmp/a.sgf"));
    try std.testing.expect(!ring.has("/tmp/a.sg"));
    try std.testing.expect(!ring.has("/tmp/a.sgf2"));
    try std.testing.expect(!ring.has(""));
    var buf: [32]u8 = undefined;
    for (0..max_granted) |i| ring.grant(try std.fmt.bufPrint(&buf, "/tmp/f{d}", .{i}));
    try std.testing.expect(!ring.has("/tmp/a.sgf")); // 被挤出
    try std.testing.expect(ring.has("/tmp/f15"));
}

test "v3.3: read grants and write grants are separate books" {
    var app = App{ .env_map = undefined, .io = undefined };
    // 打开 / 拖入的:可读,不可写
    app.read_grants.grant("/tmp/opened.sgf");
    try std.testing.expect(app.read_grants.has("/tmp/opened.sgf"));
    try std.testing.expect(!app.write_grants.has("/tmp/opened.sgf"));
    // 保存对话框选的:可写,不可读
    app.write_grants.grant("/tmp/saved.sgf");
    try std.testing.expect(app.write_grants.has("/tmp/saved.sgf"));
    try std.testing.expect(!app.read_grants.has("/tmp/saved.sgf"));
    // 一本账挤满不影响另一本
    var buf: [32]u8 = undefined;
    for (0..max_granted) |i| app.write_grants.grant(try std.fmt.bufPrint(&buf, "/tmp/w{d}", .{i}));
    try std.testing.expect(app.read_grants.has("/tmp/opened.sgf"));
    try std.testing.expect(!app.write_grants.has("/tmp/saved.sgf"));
}

fn fakeInvocation(payload: []const u8) native_sdk.bridge.Invocation {
    var inv: native_sdk.bridge.Invocation = undefined;
    inv.request.payload = payload;
    return inv;
}

test "v3.3: bridge refuses to write a read-granted path and to read a write-granted one" {
    var app = App{ .env_map = undefined, .io = std.testing.io };
    var out: [256]u8 = undefined;
    app.read_grants.grant("/nonexistent-goban/opened.sgf");
    app.write_grants.grant("/nonexistent-goban/saved.sgf");
    try std.testing.expectError(error.PathNotGranted, writeTextFile(&app, fakeInvocation(
        \\{"path":"/nonexistent-goban/opened.sgf","b64":"eA=="}
    ), &out));
    try std.testing.expectError(error.PathNotGranted, readTextFile(&app, fakeInvocation(
        \\{"path":"/nonexistent-goban/saved.sgf"}
    ), &out));
}

test "v3.3: atomic write replaces the target and leaves no temp file; empty file reads as \"\"" {
    const io = std.testing.io;
    var tmp_dir = std.testing.tmpDir(.{ .iterate = true });
    defer tmp_dir.cleanup();
    var dir_buf: [max_path]u8 = undefined;
    const dir_len = try tmp_dir.dir.realPath(io, &dir_buf);
    const dir_path = dir_buf[0..dir_len];
    var path_buf: [max_path]u8 = undefined;
    const path = try std.fmt.bufPrint(&path_buf, "{s}/game.sgf", .{dir_path});

    try atomicWrite(io, path, "old contents");
    try atomicWrite(io, path, "new");
    var read_buf: [64]u8 = undefined;
    const got = try tmp_dir.dir.readFile(io, "game.sgf", &read_buf);
    try std.testing.expectEqualStrings("new", got);

    // 目录里只剩目标,没有 .goban-tmp- 残留
    var it = tmp_dir.dir.iterate();
    var count: usize = 0;
    while (try it.next(io)) |entry| {
        count += 1;
        try std.testing.expect(std.mem.indexOf(u8, entry.name, tmp_infix) == null);
    }
    try std.testing.expectEqual(@as(usize, 1), count);

    // 经桥:写空内容 → 空文件;读空文件 → JSON ""
    var app = App{ .env_map = undefined, .io = io };
    app.write_grants.grant(path);
    app.read_grants.grant(path);
    var payload_buf: [max_path + 64]u8 = undefined;
    var out: [256]u8 = undefined;
    const wp = try std.fmt.bufPrint(&payload_buf, "{{\"path\":\"{s}\",\"b64\":\"\"}}", .{path});
    try std.testing.expectEqualStrings("true", try writeTextFile(&app, fakeInvocation(wp), &out));
    const rp = try std.fmt.bufPrint(&payload_buf, "{{\"path\":\"{s}\"}}", .{path});
    try std.testing.expectEqualStrings("\"\"", try readTextFile(&app, fakeInvocation(rp), &out));
}

test "v3.3: atomic write into a missing directory fails without touching anything" {
    try std.testing.expectError(error.FileNotFound, atomicWrite(std.testing.io, "/nonexistent-goban-dir/x.sgf", "x"));
}

test "v3.3: temp path sits next to the target" {
    var buf: [max_path + tmp_suffix_len]u8 = undefined;
    const got = tmpPathFor("/a/b.sgf", 0xab, &buf) orelse return error.TestUnexpectedResult;
    try std.testing.expectEqualStrings("/a/b.sgf.goban-tmp-00000000000000ab", got);
}

test "v3.3: windowColorScheme accepts only dark / light / system" {
    try std.testing.expect(isColorSchemeName("dark"));
    try std.testing.expect(isColorSchemeName("light"));
    try std.testing.expect(isColorSchemeName("system"));
    try std.testing.expect(!isColorSchemeName("night"));
    try std.testing.expect(!isColorSchemeName(""));
    var app = App{ .env_map = undefined, .io = undefined };
    var out: [16]u8 = undefined;
    // runtime 还没到(没有窗口)时也回 true;非法值明说
    try std.testing.expectEqualStrings("true", try windowColorScheme(&app, fakeInvocation(
        \\{"scheme":"dark"}
    ), &out));
    try std.testing.expectError(error.InvalidRequest, windowColorScheme(&app, fakeInvocation(
        \\{"scheme":"night"}
    ), &out));
}

test "release builds do not trust the dev server origin" {
    var has_dev = false;
    for (allowed_origins) |o| {
        if (std.mem.eql(u8, o, "http://127.0.0.1:5173")) has_dev = true;
    }
    try std.testing.expectEqual(builtin.mode == .Debug, has_dev);
}
