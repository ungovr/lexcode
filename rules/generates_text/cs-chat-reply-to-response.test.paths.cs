// lexcode-expect: 1
// Where a model's reply reaches the response and where it does not (#13205 review A5). It counts
// once: an action whose whole body is one try statement that returns the reply from inside the try.
// It does not count (a positive fixture, so the address signal rule may match the same calls): an
// action whose whole body is one try statement, which stores the reply and returns no content (the
// try as a whole is not the action's value), the same through the OpenAI SDK, an action that
// returns only the status of the model's HTTP response (its code, whether it succeeded, its reason
// phrase), an action whose body is one using or if statement that stores the reply, a lone
// statement of every other kind the sink's keyword list names that stores it (#13531 R2), and a
// reply returned as an anonymous object from a lone try (a known gap, #13531 R1).
using System.Collections.Generic;
using System.Net.Http;
using Microsoft.AspNetCore.Mvc;
using OpenAI.Chat;

namespace Demo.Generated;

public interface IReplyStore
{
    Task SaveAsync(string text);
    void Save(string text);
    IAsyncDisposable Begin();
}

[ApiController]
public class StoredReplyController(HttpClient http, ChatClient client, IReplyStore db) : ControllerBase
{
    private readonly object gate = new();

    [HttpPost("returned")]
    public async Task<IActionResult> Returned(HttpContent body)
    {
        try
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            return Ok(await r.Content.ReadAsStringAsync());
        }
        catch (HttpRequestException)
        {
            return StatusCode(502);
        }
    }

    [HttpPost("http")]
    public async Task<IActionResult> Stored(HttpContent body)
    {
        try
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        }
        catch (HttpRequestException)
        {
            return StatusCode(502);
        }
    }

    [HttpPost("sdk")]
    public async Task<IActionResult> StoredSdk(string prompt)
    {
        try
        {
            var r = await client.CompleteChatAsync(prompt);
            await db.SaveAsync(r.Value.Content[0].Text);
            return NoContent();
        }
        catch (Exception)
        {
            return StatusCode(500);
        }
    }

    [HttpPost("status")]
    public async Task<IActionResult> Status(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
        return Ok(r.StatusCode);
    }

    [HttpPost("ok")]
    public async Task<IActionResult> Succeeded(HttpContent body)
    {
        var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
        return Ok(new Status { Succeeded = r.IsSuccessStatusCode, Reason = r.ReasonPhrase });
    }

    [HttpPost("using")]
    public async Task<IActionResult> StoredUsing(HttpContent body)
    {
        using (var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body))
        {
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        }
    }

    [HttpPost("if")]
    public async Task<IActionResult> StoredIf(HttpContent body, bool keep)
    {
        if (keep)
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        }
    }

    // A known gap (#13531 R1): the engine drops a value placed in an anonymous object, so a reply
    // returned as one is not read, here inside a lone try as everywhere else (rules/README.md,
    // Known C# gaps). Before the sink was narrowed (#13205 A5) the whole try was the value and
    // read these by coincidence.
    [HttpPost("anon")]
    public async Task<IActionResult> Anon(HttpContent body)
    {
        try
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            var t = await r.Content.ReadAsStringAsync();
            return Ok(new { t });
        }
        catch (HttpRequestException)
        {
            return StatusCode(502);
        }
    }

    [HttpPost("anon-json")]
    public async Task<IActionResult> AnonJson(string prompt)
    {
        try
        {
            var r = await client.CompleteChatAsync(prompt);
            var t = r.Value.Content[0].Text;
            return Json(new { reply = t });
        }
        catch (Exception)
        {
            return StatusCode(500);
        }
    }

    // A lone statement of each kind the sink's keyword list names, storing the reply and returning
    // no content (#13531 R2): deleting a keyword from the list makes its case match. The checked,
    // unchecked and await using cases are not in the list; the engine reads no taint in the first
    // two and binds the third as using.
    [HttpPost("switch")]
    public async Task<IActionResult> StoredSwitch(HttpContent body, int mode)
    {
        switch (mode)
        {
            default:
                var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
                await db.SaveAsync(await r.Content.ReadAsStringAsync());
                return NoContent();
        }
    }

    [HttpPost("lock")]
    public IActionResult StoredLock(HttpContent body)
    {
        lock (gate)
        {
            var r = http.PostAsync("https://api.openai.com/v1/chat/completions", body).Result;
            db.Save(r.Content.ReadAsStringAsync().Result);
            return NoContent();
        }
    }

    // A lone loop compiles as a whole action body only in an iterator (#13531 review).
    [HttpPost("foreach")]
    public async IAsyncEnumerable<string> StoredForeach(HttpContent[] bodies)
    {
        foreach (var body in bodies)
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            yield break;
        }
    }

    [HttpPost("for")]
    public async Task<IActionResult> StoredFor(HttpContent body)
    {
        for (;;)
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        }
    }

    [HttpPost("while")]
    public async Task<IActionResult> StoredWhile(HttpContent body)
    {
        while (true)
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        }
    }

    [HttpPost("do")]
    public async Task<IActionResult> StoredDo(HttpContent body)
    {
        do
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        } while (true);
    }

    [HttpPost("checked")]
    public async Task<IActionResult> StoredChecked(HttpContent body)
    {
        checked
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        }
    }

    [HttpPost("unchecked")]
    public async Task<IActionResult> StoredUnchecked(HttpContent body)
    {
        unchecked
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        }
    }

    [HttpPost("unsafe")]
    public IActionResult StoredUnsafe(HttpContent body)
    {
        unsafe
        {
            var r = http.PostAsync("https://api.openai.com/v1/chat/completions", body).Result;
            db.Save(r.Content.ReadAsStringAsync().Result);
            return NoContent();
        }
    }

    [HttpPost("fixed")]
    public unsafe IActionResult StoredFixed(HttpContent body, byte[] buffer)
    {
        fixed (byte* p = buffer)
        {
            var r = http.PostAsync("https://api.openai.com/v1/chat/completions", body).Result;
            db.Save(r.Content.ReadAsStringAsync().Result);
            return NoContent();
        }
    }

    [HttpPost("await-foreach")]
    public async IAsyncEnumerable<string> StoredAwaitForeach(IAsyncEnumerable<HttpContent> bodies)
    {
        await foreach (var body in bodies)
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            yield break;
        }
    }

    [HttpPost("await-using")]
    public async Task<IActionResult> StoredAwaitUsing(HttpContent body)
    {
        await using (var scope = db.Begin())
        {
            var r = await http.PostAsync("https://api.openai.com/v1/chat/completions", body);
            await db.SaveAsync(await r.Content.ReadAsStringAsync());
            return NoContent();
        }
    }
}

public class Status
{
    public bool Succeeded { get; set; }
    public string? Reason { get; set; }
}
