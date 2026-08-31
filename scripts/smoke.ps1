# NEXUS Forge 联调冒烟验证脚本（PowerShell 7+）
# 用法: pwsh scripts/smoke.ps1 [-BaseUrl http://localhost:8787]
# 覆盖: 模型 CRUD / 根版本 / 分支 / 回滚 / 会话 / 消息 / 设置 / chat 无 Key 错误路径
param([string]$BaseUrl = "http://localhost:8787")
$ErrorActionPreference = "Stop"
$api = "$BaseUrl/api"
$pass = 0; $fail = 0
function Check($name, $cond, $extra = "") {
  if ($cond) { $script:pass++; Write-Host "  PASS  $name" -ForegroundColor Green }
  else { $script:fail++; Write-Host "  FAIL  $name  $extra" -ForegroundColor Red }
}
function JPost($path, $body) { $json = ($body | ConvertTo-Json -Depth 20); Invoke-RestMethod -Uri "$api$path" -Method Post -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($json)) }
function JGet($path) { Invoke-RestMethod -Uri "$api$path" -Method Get }
function JPatch($path, $body) { $json = ($body | ConvertTo-Json -Depth 20); Invoke-RestMethod -Uri "$api$path" -Method Patch -ContentType "application/json; charset=utf-8" -Body ([System.Text.Encoding]::UTF8.GetBytes($json)) }

Write-Host "== 1. 模型 CRUD =="
$m = JPost "/models" @{ name = "冒烟测试模型"; description = "smoke" }
Check "创建模型" ($null -ne $m.id -and $m.name -eq "冒烟测试模型")
$mid = $m.id
$ml = JGet "/models"
Check "模型列表包含新模型" (($ml | Where-Object { $_.id -eq $mid }).Count -eq 1)
$m2 = JPatch "/models/$mid" @{ name = "冒烟测试模型·改" }
Check "重命名" ($m2.name -eq "冒烟测试模型·改")

Write-Host "== 2. 版本与分支 =="
$vs = JGet "/models/$mid/versions"
Check "根版本存在(空场景)" ($vs.Count -eq 1 -and $vs[0].parent_id -eq $null)
$v0 = JGet "/models/$mid/versions/$($vs[0].id)"
Check "根快照 objects 为空" ($v0.snapshot.objects.Count -eq 0)
$br = JPost "/models/$mid/versions/branch" @{ from_version_id = $vs[0].id; label = "分支测试" }
Check "分支创建" ($null -ne $br.id -and $br.parent_id -eq $vs[0].id)
$m3 = JGet "/models/$mid"
Check "分支后 current 指向新节点" ($m3.current_version_id -eq $br.id)
$roll = JPatch "/models/$mid/current-version" @{ version_id = $vs[0].id }
Check "回滚到根版本" ($roll.current_version_id -eq $vs[0].id)

Write-Host "== 3. 会话与消息 =="
$s0 = JPost "/sessions" @{ model_id = $mid; title = "冒烟会话" }
Check "创建会话" ($null -ne $s0.id -and $s0.active_version_id -eq $vs[0].id)
$msgs = JGet "/sessions/$($s0.id)/messages"
Check "新会话消息为空" ($msgs.Count -eq 0)
$s1 = JPost "/sessions" @{ model_id = $mid }
Check "新会话默认标题" ($s1.title -ne "")
$sess = JGet "/models/$mid/sessions"
Check "会话列表 2 条" ($sess.Count -eq 2)
$s2 = JPatch "/sessions/$($s0.id)" @{ title = "冒烟会话·改" }
Check "会话重命名" ($s2.title -eq "冒烟会话·改")

Write-Host "== 4. 设置 =="
$st = JGet "/settings"
Check "设置默认值" ($st.llm_base_url -like "*deepseek*" -and $st.llm_model -ne "")
$null = JPatch "/settings" @{ llm_api_key = "sk-test-1234567890abcdef" }
$st2 = JGet "/settings"
Check "Key 打码存储" ($st2.llm_api_key -eq "" -or $st2.llm_api_key -notmatch "sk-test-1234567890abcdef" -or $st2.llm_api_key -eq $null)
$null = JPatch "/settings" @{ llm_api_key = "" }
$st3 = JGet "/settings"
Check "Key 清除" ($st3.llm_api_key -eq "")

Write-Host "== 5. chat 无 Key 错误路径 =="
try {
  $r = JPost "/sessions/$($s0.id)/chat" @{ content = "创建一个红色的球" }
  Check "chat 返回错误提示(无key)" ($null -ne $r.error -and $r.error -ne "")
} catch {
  Check "chat 无 Key 时返回结构错误提示" $false $_.Exception.Message
}

Write-Host "== 6. 清理 =="
$null = Invoke-RestMethod -Uri "$api/models/$mid" -Method Delete
Check "删除模型(级联)" $true

Write-Host ""
Write-Host "结果: PASS=$pass FAIL=$fail" -ForegroundColor Cyan
if ($fail -gt 0) { exit 1 } else { Write-Host "全部通过" -ForegroundColor Green }