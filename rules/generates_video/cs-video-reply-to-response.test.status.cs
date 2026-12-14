// lexcode-expect: 3
// The status of a video model's HTTP response sent back with its body still counts (#13531 R5):
// the code interpolated beside the body, the code given to StatusCode with the body, and the code
// joined to the body. The status alone does not (cs-video-reply-to-response.neg.test.status.cs).
using System.Net.Http;
using Microsoft.AspNetCore.Mvc;

namespace Demo.Generated;

public class VideoStatusBodyController(HttpClient http) : ControllerBase
{
    public async Task<IActionResult> Interpolated(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        var text = await r.Content.ReadAsStringAsync();
        return Ok($"{r.StatusCode}: {text}");
    }

    public async Task<IActionResult> WithBody(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        var text = await r.Content.ReadAsStringAsync();
        return StatusCode((int)r.StatusCode, text);
    }

    public async Task<IActionResult> Joined(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        var text = await r.Content.ReadAsStringAsync();
        return Ok(r.StatusCode + text);
    }
}
