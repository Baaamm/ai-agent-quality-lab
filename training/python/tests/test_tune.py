import pytest
from optuna.trial import FixedTrial

import tune

PARAMS = {"learning_rate": 0.0002, "lora_r": 8, "lora_dropout": 0.05, "epochs": 3}


def test_search_space_accepts_the_defaults_of_the_training():
    assert tune.suggest_params(FixedTrial(PARAMS)) == PARAMS


def test_alpha_is_twice_the_rank():
    flags = tune.to_flags(PARAMS)

    assert flags[flags.index("--lora-alpha") + 1] == "16"


def test_reads_the_accuracy_from_the_output():
    assert tune.read_accuracy("loss 0.1\nvalidation accuracy: 0.875\n") == 0.875


def test_missing_accuracy_is_an_error():
    with pytest.raises(ValueError):
        tune.read_accuracy("training failed")
