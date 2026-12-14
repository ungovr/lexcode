// lexcode-expect: 0
// Only the status of a video model's HTTP response sent back (#13531 R5, as in the chat and Gemini
// evidence rules): its code, whether it succeeded and its reason phrase, returned, cast, turned to
// text, held in a local or put in the ViewBag. None is a clip the model made.
using System.Net.Http;
using Microsoft.AspNetCore.Mvc;

namespace Demo.Generated;

public class VideoStatusController(HttpClient http) : Controller
{
    public async Task<IActionResult> Code(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        return Ok(r.StatusCode);
    }

    public async Task<IActionResult> Cast(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        return StatusCode((int)r.StatusCode);
    }

    public async Task<IActionResult> Succeeded(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        return Ok(r.IsSuccessStatusCode);
    }

    public async Task<IActionResult> Reason(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        return Ok(r.ReasonPhrase);
    }

    public async Task<IActionResult> AsText(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        return Content(r.StatusCode.ToString());
    }

    public async Task<IActionResult> Held(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        var code = (int)r.StatusCode;
        return Ok(code);
    }

    public async Task<IActionResult> Bag(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/videos", body);
        ViewBag.Status = r.StatusCode;
        return View();
    }
}
