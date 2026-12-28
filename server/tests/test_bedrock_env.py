import pytest
from typer.testing import CliRunner

from capture.bedrock_env import with_bedrock_env
from capture.cli import app
from capture.config import Settings

ENV = """DB_PASSWORD=db-secret
DATABASE_URL=mysql://other
BEDROCK_API_KEY="key-secret"
BEDROCK_REGION=eu-west-1
BEDROCK_OCR_MODEL=eu.anthropic.test
BEDROCK_CHAT_MODEL=ignored
"""


def test_only_the_three_bedrock_settings_are_taken(tmp_path):
    path = tmp_path / "env"
    path.write_text(ENV, encoding="utf-8")
    before = Settings()
    after = with_bedrock_env(before, path)
    changed = {k for k in Settings.model_fields if getattr(before, k) != getattr(after, k)}
    assert changed == {"reader", "vlm_provider", "vlm_api_key", "bedrock_region", "vlm_model"}
    assert (after.vlm_api_key, after.bedrock_region, after.vlm_model) == ("key-secret", "eu-west-1", "eu.anthropic.test")


def test_region_and_model_are_optional_but_the_key_is_not(tmp_path):
    path = tmp_path / "env"
    path.write_text("BEDROCK_API_KEY=k\nBEDROCK_REGION=\n", encoding="utf-8")
    assert with_bedrock_env(Settings(), path).bedrock_region == Settings().bedrock_region
    path.write_text("DB_PASSWORD=db-secret\n", encoding="utf-8")
    with pytest.raises(ValueError, match="no BEDROCK_API_KEY"):
        with_bedrock_env(Settings(), path)


def test_eval_explains_a_file_it_cannot_use(tmp_path):
    path = tmp_path / "env"
    path.write_text("DB_PASSWORD=db-secret\n", encoding="utf-8")
    result = CliRunner().invoke(app, ["eval", "--bedrock-env", str(path)])
    assert result.exit_code == 1
    assert "no BEDROCK_API_KEY" in result.output and "db-secret" not in result.output
    assert CliRunner().invoke(app, ["eval", "--rules", "--bedrock-env", str(path)]).exit_code == 1
